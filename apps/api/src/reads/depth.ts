import type { Depth, Measured } from '@invictus/contracts';
import { createAmount, createRatio, formatRatio, multiplyRatios, parseRatio, type Ratio } from '@invictus/core';
import { binPointsSchema, type TickPoint, tickDepthBins, tickPointsSchema, usdFigure } from '@invictus/data';
import {
  integerSquareRoot,
  MAX_TICK,
  MIN_TICK,
  meteora,
  reserveLiquidity,
  reservePrice,
  sqrtPriceToPrice,
  sqrtPriceToTick,
  tickToPrice,
} from '@invictus/protocols';
import { missing, priceFigure } from './figure.ts';

/** What one tick pool's depth answer reads, from the stored state, distribution and quote token price. */
export type DepthRow = {
  family: string;
  /** `stable` for a constant-product pool on the stable curve. */
  curve: string | null;
  protocol: string;
  variant: string;
  decimals0: number | null;
  decimals1: number | null;
  /** The pool's price base is token0; else token1. */
  base_is_token0: boolean | null;
  sqrt_price: string | null;
  tick: number | null;
  bin_step: number | null;
  active_bin_id: number | null;
  reserve0: string | null;
  reserve1: string | null;
  state_at: string | null;
  depth_state: 'exact' | 'unavailable' | null;
  depth_reason: string | null;
  grid: string | null;
  points: unknown;
  quote_price: string | null;
  quote_price_state: string | null;
  quote_price_reason: string | null;
  quote_price_at: string | null;
};

export type DepthSettings = { binTicks: number; binsEachSide: number; places: number; staleAfterSeconds: number };

/** Why the pool has no depth to show; the caller answers 503 with it. */
export class NoDepth extends Error {}

const inverse = (price: Ratio): Ratio => createRatio(price.denominator, price.numerator);
const units = (value: bigint): string => value.toString();

/** A distribution as bins, every price token1 per token0 with `low` below `high`, whichever grid the pool has. */
type Grid = Readonly<{
  kind: 'ticks' | 'bins';
  spot: Ratio;
  bins: readonly Readonly<{ low: Ratio; high: Ratio; amount0: bigint; amount1: bigint }>[];
  /** Index in `bins` of the bin the price is in. */
  active: number;
}>;

type Book = Readonly<{ sqrtPrice: bigint; tick: number; points: readonly TickPoint[]; spot?: Ratio }>;

/** A tick pool's stored price and distribution. */
function tickBook(row: DepthRow): Book {
  if (row.sqrt_price === null || row.tick === null) throw new NoDepth('The pool state is not stored yet');
  if (row.depth_state === null) throw new NoDepth('The distribution is not stored yet');
  if (row.depth_state === 'unavailable') throw new NoDepth(row.depth_reason ?? 'The distribution is unavailable');
  const points = tickPointsSchema.safeParse(row.points);
  if (!points.success || row.grid !== 'ticks') throw new NoDepth('The stored distribution is not readable');
  return { sqrtPrice: BigInt(row.sqrt_price), tick: row.tick, points: points.data };
}

/**
 * A constant-product pool is one position over the whole price range holding `L = ⌊√(r0·r1)⌋`, priced at `r1 / r0`:
 * the same bins as a full-range tick position. The price is `⌊√(r1·2^192 / r0)⌋` in Q96; a pool whose reserves put the
 * price outside the tick range has no depth to show. The price shown is the exact `r1 / r0`, not the rounded root.
 */
function reserveBook(row: DepthRow, decimals0: number, decimals1: number): Book {
  if (row.curve === 'stable') throw new NoDepth('A stable-curve pool is not shown as constant product');
  if (row.reserve0 === null || row.reserve1 === null) throw new NoDepth('The pool reserves are not stored yet');
  const [reserve0, reserve1] = [BigInt(row.reserve0), BigInt(row.reserve1)];
  if (reserve0 <= 0n || reserve1 <= 0n) throw new NoDepth('The pool holds no reserve');
  try {
    const sqrtPrice = integerSquareRoot((reserve1 << 192n) / reserve0);
    const liquidity = reserveLiquidity(reserve0, reserve1).toString();
    return {
      sqrtPrice,
      tick: sqrtPriceToTick(sqrtPrice),
      spot: reservePrice(reserve0, reserve1, decimals0, decimals1),
      points: [
        { tick: MIN_TICK, net: liquidity },
        { tick: MAX_TICK, net: `-${liquidity}` },
      ],
    };
  } catch (error) {
    if (error instanceof RangeError) throw new NoDepth('The pool price is outside the range depth is shown for');
    throw error;
  }
}

/**
 * A Meteora DLMM pool's bins: each stored bin is one bin of the grid, priced `(1 + binStep / 10000) ^ id` by the
 * program's own power (`meteora.binPrice`), token X being the pool's token0. The window is `eachSide` bins either side
 * of the active one, an unlisted bin holding nothing. Only that variant stores a bin distribution.
 */
function binGrid(row: DepthRow, decimals0: number, decimals1: number, eachSide: number): Grid {
  if (row.protocol !== 'meteora' || row.variant !== 'dlmm')
    throw new NoDepth('This pool has no tick grid or reserves; its depth is not served yet');
  if (row.bin_step === null || row.active_bin_id === null) throw new NoDepth('The pool state is not stored yet');
  if (row.depth_state === null) throw new NoDepth('The distribution is not stored yet');
  if (row.depth_state === 'unavailable') throw new NoDepth(row.depth_reason ?? 'The distribution is unavailable');
  const points = binPointsSchema.safeParse(row.points);
  if (!points.success || row.grid !== 'bins') throw new NoDepth('The stored distribution is not readable');
  const { bin_step: step, active_bin_id: active } = row;
  const price = (id: number): Ratio => {
    const raw = meteora.binPrice(id, step);
    if (raw === undefined) throw new NoDepth('The pool price is outside the range depth is shown for');
    return createRatio(raw * 10n ** BigInt(decimals0), (1n << 64n) * 10n ** BigInt(decimals1));
  };
  const held = new Map(points.data.map((point) => [point.bin, point]));
  const first = active - eachSide;
  const bins = Array.from({ length: 2 * eachSide + 1 }, (_, i) => {
    const id = first + i;
    const point = held.get(id);
    return {
      low: price(id),
      high: price(id + 1),
      amount0: BigInt(point?.x ?? 0),
      amount1: BigInt(point?.y ?? 0),
    };
  });
  return { kind: 'bins', spot: price(active), bins, active: eachSide };
}

/** A tick or reserve pool's bins, on the tick grid. */
function tickGrid(row: DepthRow, decimals0: number, decimals1: number, settings: DepthSettings): Grid {
  const {
    sqrtPrice,
    tick,
    points,
    spot: exactSpot,
  } = row.family === 'reserve' ? reserveBook(row, decimals0, decimals1) : tickBook(row);
  const { bins, active } = tickDepthBins(points, { sqrtPrice, tick }, settings.binTicks, settings.binsEachSide);
  return {
    kind: 'ticks',
    spot: exactSpot ?? sqrtPriceToPrice(sqrtPrice, decimals0, decimals1),
    bins: bins.map((bin) => ({
      low: tickToPrice(bin.tickLower, decimals0, decimals1),
      high: tickToPrice(bin.tickUpper, decimals0, decimals1),
      amount0: bin.amount0,
      amount1: bin.amount1,
    })),
    active,
  };
}

/**
 * The pool's liquidity in price bins around its price, every price one base token in the quote token. A bin's USD
 * value is both sides at the quote token's USD price and the pool price now, `unavailable` without that price. A pool
 * without its state or distribution, or of a family with no stored distribution, has no depth: that throws `NoDepth`.
 */
export function depthAnswer(row: DepthRow, now: number, settings: DepthSettings): Depth {
  if (row.family !== 'tick' && row.family !== 'reserve' && row.family !== 'bin')
    throw new NoDepth('This pool has no tick grid or reserves; its depth is not served yet');
  const { decimals0, decimals1, base_is_token0: baseIs0, state_at: stateAt } = row;
  if (decimals0 === null || decimals1 === null || baseIs0 === null)
    throw new NoDepth('The pool state or its token decimals are not stored yet');
  const { kind, spot, bins, active } =
    row.family === 'bin'
      ? binGrid(row, decimals0, decimals1, settings.binsEachSide)
      : tickGrid(row, decimals0, decimals1, settings);
  const poolPrice = (price01: Ratio): Ratio => (baseIs0 ? price01 : inverse(price01));
  const places = settings.places;

  const quote = priceFigure(
    {
      price: row.quote_price,
      state: row.quote_price_state,
      reason: row.quote_price_reason,
      at: row.quote_price_at,
    },
    { now, staleAfter: settings.staleAfterSeconds },
  );
  const quoteUsd: Measured<Ratio> =
    quote.status === 'exact' || quote.status === 'stale'
      ? { status: quote.status, value: parseRatio(quote.value), observedAt: quote.observedAt }
      : missing(quote.status === 'unavailable' ? quote.reason : 'the quote token price is not settled');
  const baseUsd: Measured<Ratio> =
    quoteUsd.status === 'exact' || quoteUsd.status === 'stale'
      ? { ...quoteUsd, value: multiplyRatios(quoteUsd.value, poolPrice(spot)) }
      : quoteUsd;
  const observedAt = Number(stateAt ?? now);
  const baseDecimals = baseIs0 ? decimals0 : decimals1;
  const quoteDecimals = baseIs0 ? decimals1 : decimals0;

  const wire = bins.map((bin) => {
    const [low, high] = baseIs0 ? [bin.low, bin.high] : [inverse(bin.high), inverse(bin.low)];
    const [baseAtoms, quoteAtoms] = baseIs0 ? [bin.amount0, bin.amount1] : [bin.amount1, bin.amount0];
    const worth = usdFigure([
      { amount: createAmount(baseAtoms, baseDecimals), amountObservedAt: observedAt, price: baseUsd },
      { amount: createAmount(quoteAtoms, quoteDecimals), amountObservedAt: observedAt, price: quoteUsd },
    ]);
    return {
      low: formatRatio(low, places, 'toward-zero'),
      high: formatRatio(high, places, 'toward-zero'),
      base: units(baseAtoms),
      quote: units(quoteAtoms),
      valueUsd:
        worth.status === 'exact' || worth.status === 'stale'
          ? {
              status: worth.status,
              value: formatRatio(worth.value, places, 'toward-zero'),
              observedAt: worth.observedAt,
            }
          : missing(worth.status === 'unavailable' ? worth.reason : 'a token price is not settled'),
    };
  });
  // Bins run from the lowest pool price up; a pool priced the other way round has them in reverse tick order.
  const ordered = baseIs0 ? wire : wire.reverse();
  return {
    grid: kind,
    price: formatRatio(poolPrice(spot), places, 'toward-zero'),
    bins: ordered,
    active: baseIs0 ? active : bins.length - 1 - active,
    asOf: observedAt,
  };
}
