import { amount0Delta, amount1Delta, MAX_TICK, MIN_TICK, tickToSqrtPrice } from '@invictus/protocols';
import type { TickPoint } from './ticks.ts';

/** One bin of the book: the ticks `[tickLower, tickUpper)` and the token amounts the pool holds in them, in base units. */
export type TickBin = Readonly<{ tickLower: number; tickUpper: number; amount0: bigint; amount1: bigint }>;

export type TickBins = Readonly<{
  bins: readonly TickBin[];
  /** Index in `bins` of the bin the price is in. */
  active: number;
}>;

/**
 * The pool's liquidity in bins of `binTicks` ticks on a grid fixed at tick 0 (so the edges do not move with the price),
 * `eachSide` bins either side of the one the price is in, cut at the ends of the tick range. Below the price a bin
 * holds token1 only, above it token0 only, and the bin of the price both. Each piece of constant liquidity between
 * two edges (a bin edge or an initialised tick, or the price itself) is rounded down on its own, so a bin is short of
 * the exact amount by less than one base unit per piece. One sweep over the points: O(points + bins).
 */
export function tickDepthBins(
  points: readonly TickPoint[],
  price: Readonly<{ sqrtPrice: bigint; tick: number }>,
  binTicks: number,
  eachSide: number,
): TickBins {
  if (!Number.isInteger(binTicks) || binTicks < 1) throw new RangeError('A bin spans at least one tick');
  if (!Number.isInteger(eachSide) || eachSide < 0) throw new RangeError('Bins either side must not be negative');
  const activeBin = Math.floor(price.tick / binTicks);
  const firstBin = Math.max(activeBin - eachSide, Math.floor(MIN_TICK / binTicks));
  const lastBin = Math.min(activeBin + eachSide, Math.floor((MAX_TICK - 1) / binTicks));
  const from = Math.max(firstBin * binTicks, MIN_TICK);
  const bins = Array.from(
    { length: lastBin - firstBin + 1 },
    (_, i): { tickLower: number; tickUpper: number; amount0: bigint; amount1: bigint } => ({
      tickLower: Math.max((firstBin + i) * binTicks, MIN_TICK),
      tickUpper: Math.min((firstBin + i + 1) * binTicks, MAX_TICK),
      amount0: 0n,
      amount1: 0n,
    }),
  );

  // Liquidity in force at `from`: every point at or below it has been crossed upward.
  let liquidity = 0n;
  let next = 0;
  while (next < points.length && (points[next] as TickPoint).tick <= from) {
    liquidity += BigInt((points[next] as TickPoint).net);
    next += 1;
  }

  for (const bin of bins) {
    let start = bin.tickLower;
    while (start < bin.tickUpper) {
      const point = points[next];
      const end = point && point.tick < bin.tickUpper ? point.tick : bin.tickUpper;
      if (end > start && liquidity > 0n)
        add(bin, tickToSqrtPrice(start), tickToSqrtPrice(end), liquidity, price.sqrtPrice);
      start = end;
      // A point exactly at the end of this piece is crossed here; one at the bin's own edge is crossed with the next bin.
      if (point && point.tick === end && end < bin.tickUpper) {
        liquidity += BigInt(point.net);
        next += 1;
      }
    }
    // A point on the upper edge applies from the next bin on.
    while (next < points.length && (points[next] as TickPoint).tick <= bin.tickUpper) {
      liquidity += BigInt((points[next] as TickPoint).net);
      next += 1;
    }
  }
  return { bins, active: activeBin - firstBin };
}

/** Adds what `liquidity` holds between two sqrt prices to the bin: token1 below the price, token0 above it, both across. */
function add(
  bin: { amount0: bigint; amount1: bigint },
  low: bigint,
  high: bigint,
  liquidity: bigint,
  current: bigint,
): void {
  if (current >= high) bin.amount1 += amount1Delta(low, high, liquidity, false);
  else if (current <= low) bin.amount0 += amount0Delta(low, high, liquidity, false);
  else {
    bin.amount1 += amount1Delta(low, current, liquidity, false);
    bin.amount0 += amount0Delta(current, high, liquidity, false);
  }
}
