import { createRatio, type Ratio } from '@invictus/core';
import { amount0Delta, amount1Delta, MAX_TICK, MIN_TICK, tickToSqrtPrice } from '@invictus/protocols';

const Q192 = 1n << 192n;
const PPB = 1_000_000_000n;
const YEAR_SECONDS = 31_536_000;
/** A reference liquidity the notional deposit is scaled from; any positive value gives the same result to rounding. */
const REFERENCE_LIQUIDITY = 1n << 64n;

/** One swap of the window as stored: signed amounts from the pool's view and the state after it. */
export type ReplaySwap = Readonly<{
  /** Unix seconds. */
  time: number;
  amount0: bigint;
  amount1: bigint;
  tick: number | null;
  sqrtPrice: bigint | null;
  /** The pool's active liquidity after the swap. */
  liquidity: bigint | null;
  /** The swap's own fee in parts per billion, when its event carries it. */
  feePpb: bigint | null;
}>;

export type RangeReplayInput = Readonly<{
  /** The pool's state at the window's start: after its last swap at or before `from`. */
  start: Readonly<{ sqrtPrice: bigint; tick: number }>;
  /** The window, Unix seconds, `from < to`. */
  from: number;
  to: number;
  /** Swaps with `from <= time < to`, ascending (a swap at the same second keeps its stored order). */
  swaps: readonly ReplaySwap[];
  /** The position's ticks, `tickLower < tickUpper`, within the pool's ticks. */
  tickLower: number;
  tickUpper: number;
  /** The notional deposit's worth in token1 base units at the start price. */
  notional: bigint;
  /** The pool's fee in parts per billion, for a swap that carries none; null when the pool has none stored. */
  poolFeePpb: bigint | null;
}>;

/** Percents are exact ratios (5 means 5%); the caller names the rounding when it writes them. */
export type RangeReplay =
  | Readonly<{
      state: 'exact';
      /** Share of the window the pool's tick was inside the range, 0 to 100. */
      inRangePercent: Ratio;
      /** Fees earned over the notional, annualised, in percent. */
      feeAprPercent: Ratio;
      /** The position and its fees against holding the deposit, both at the end price, in percent. */
      versusHoldPercent: Ratio;
    }>
  | Readonly<{ state: 'unavailable'; reason: string }>;

const unavailable = (reason: string): RangeReplay => ({ state: 'unavailable', reason });

/** Token1 base units per token0 base unit at a sqrt price, exact. */
const priceOf = (sqrtPrice: bigint): Ratio => createRatio(sqrtPrice * sqrtPrice, Q192);
const worth = (amount0: bigint, amount1: bigint, price: Ratio): Ratio =>
  createRatio(amount0 * price.numerator + amount1 * price.denominator, price.denominator);

const clamp = (value: bigint, low: bigint, high: bigint): bigint => (value < low ? low : value > high ? high : value);

/** The amounts a liquidity holds at a price inside or outside the range, rounded down (the deposit is not rounded up). */
function holdings(liquidity: bigint, sqrtPrice: bigint, lower: bigint, upper: bigint): [bigint, bigint] {
  const at = clamp(sqrtPrice, lower, upper);
  return [amount0Delta(at, upper, liquidity, false), amount1Delta(lower, at, liquidity, false)];
}

/**
 * Replays the stored swaps of a window over a price range. The position is sized at the window's start from the
 * notional deposit, split at the start price for the range (the Uniswap v3 liquidity formulas, exact). Each swap whose
 * tick after it is inside the range earns the swap's input times its fee rate times L / (L_swap + L), where L_swap is
 * the liquidity stored with that swap, rounded down for each token and swap. A swap without a stored tick or liquidity,
 * a pool without a fee, or a range the deposit does not fit makes the answer unavailable with the reason: nothing is
 * interpolated. The share of time in range holds the tick after each swap until the next. A swap that crosses ticks is
 * attributed at its end state. O(swaps).
 */
export function replayRange(input: RangeReplayInput): RangeReplay {
  const { start, from, to, swaps, tickLower, tickUpper, notional } = input;
  if (!(from < to)) throw new RangeError('The window must be forward');
  if (tickLower >= tickUpper || tickLower < MIN_TICK || tickUpper > MAX_TICK) throw new RangeError('Bad range');
  if (notional <= 0n) throw new RangeError('The notional must be above zero');
  const lower = tickToSqrtPrice(tickLower);
  const upper = tickToSqrtPrice(tickUpper);

  // The liquidity of the notional: scale a reference position so its worth at the start price is the notional.
  const [reference0, reference1] = holdings(REFERENCE_LIQUIDITY, start.sqrtPrice, lower, upper);
  const referenceWorth = worth(reference0, reference1, priceOf(start.sqrtPrice));
  const liquidity = (REFERENCE_LIQUIDITY * notional * referenceWorth.denominator) / referenceWorth.numerator;
  if (liquidity <= 0n) return unavailable('the deposit is too small for this range');
  const [deposit0, deposit1] = holdings(liquidity, start.sqrtPrice, lower, upper);

  let fees0 = 0n;
  let fees1 = 0n;
  let inRangeSeconds = 0;
  let at = from;
  let tick = start.tick;
  let sqrtPrice = start.sqrtPrice;
  for (const swap of swaps) {
    if (swap.time < at) throw new RangeError('Swaps must ascend by time');
    if (swap.tick === null || swap.liquidity === null || swap.sqrtPrice === null)
      return unavailable('a swap in the window has no stored tick, price or liquidity');
    if (tickLower <= tick && tick < tickUpper) inRangeSeconds += swap.time - at;
    at = swap.time;
    tick = swap.tick;
    sqrtPrice = swap.sqrtPrice;
    if (!(tickLower <= tick && tick < tickUpper)) continue;
    const feePpb = swap.feePpb ?? input.poolFeePpb;
    if (feePpb === null) return unavailable('the pool has no stored fee');
    const [in0, in1] = [swap.amount0 > 0n ? swap.amount0 : 0n, swap.amount1 > 0n ? swap.amount1 : 0n];
    const share = (amount: bigint): bigint => (((amount * feePpb) / PPB) * liquidity) / (swap.liquidity! + liquidity);
    fees0 += share(in0);
    fees1 += share(in1);
  }
  if (tickLower <= tick && tick < tickUpper) inRangeSeconds += to - at;

  const end = priceOf(sqrtPrice);
  const [end0, end1] = holdings(liquidity, sqrtPrice, lower, upper);
  const held = worth(deposit0, deposit1, end);
  const kept = worth(end0 + fees0, end1 + fees1, end);
  const feeWorth = worth(fees0, fees1, end);
  const startWorth = worth(deposit0, deposit1, priceOf(start.sqrtPrice));
  if (startWorth.numerator === 0n || held.numerator === 0n) return unavailable('the deposit has no worth to compare');
  const percent = (ratio: Ratio): Ratio => createRatio(ratio.numerator * 100n, ratio.denominator);
  return {
    state: 'exact',
    inRangePercent: percent(createRatio(BigInt(inRangeSeconds), BigInt(to - from))),
    feeAprPercent: percent(
      createRatio(
        feeWorth.numerator * BigInt(YEAR_SECONDS) * startWorth.denominator,
        feeWorth.denominator * BigInt(to - from) * startWorth.numerator,
      ),
    ),
    versusHoldPercent: percent(
      createRatio(
        kept.numerator * held.denominator - held.numerator * kept.denominator,
        kept.denominator * held.numerator,
      ),
    ),
  };
}
