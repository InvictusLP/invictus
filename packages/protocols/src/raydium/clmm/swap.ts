import type { ClmmConfig } from './config.ts';
import type { ClmmPool } from './pool.ts';
import { TICKS_PER_ARRAY, type TickArray, tickArrayStart } from './tick-array.ts';
import {
  MAX_SQRT_PRICE_X64,
  MAX_TICK,
  MIN_SQRT_PRICE_X64,
  MIN_TICK,
  sqrtPriceAtTick,
  tickAtSqrtPrice,
} from './tick-math.ts';

const Q64 = 1n << 64n;
const U64 = Q64 - 1n;
const U128 = (1n << 128n) - 1n;
const FEE_DENOMINATOR = 1_000_000n;
/** The pool's default bitmap has one bit per tick array, 512 on either side of the array that starts at tick 0. */
const BITMAP_BITS = 1024;
const BITMAP_CENTRE = 512;

export type ClmmFailure =
  | 'inactive'
  | 'unsupported'
  | 'overflow'
  | 'zero-amount'
  | 'missing-tick-array'
  | 'insufficient-liquidity';

/** What a swap of `amountIn` does, all in base units; `fee` is part of what the swap takes from the input. */
export type ClmmQuote = Readonly<{
  amountIn: bigint;
  amountOut: bigint;
  fee: bigint;
  /** The pool's state after the swap. */
  sqrtPriceX64: bigint;
  tickCurrent: number;
  liquidity: bigint;
  ticksCrossed: number;
}>;

export type ClmmQuoteResult =
  | Readonly<{ ok: true; quote: ClmmQuote }>
  /** `tickArrayStart` names the array to fetch when the reason is `missing-tick-array`. */
  | Readonly<{ ok: false; reason: ClmmFailure; tickArrayStart?: number }>;

class Stop extends Error {
  failure: ClmmFailure;
  start: number | undefined;
  constructor(failure: ClmmFailure, start?: number) {
    super(failure);
    this.failure = failure;
    this.start = start;
  }
}

/** The price a step may reach: the tick's, unless the swap's limit comes first in its direction. */
const bound = (tickPrice: bigint, limit: bigint, zeroForOne: boolean) =>
  zeroForOne === tickPrice < limit ? limit : tickPrice;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** `get_delta_amounts_for_swap`: the input and output between two prices; a value past u64 is `undefined`. */
function amountsBetween(a: bigint, b: bigint, liquidity: bigint, zeroForOne: boolean) {
  const [low, high] = a < b ? [a, b] : [b, a];
  if (low === 0n) throw new Stop('overflow');
  const amount1X64 = liquidity * (high - low);
  const product = low * high;
  const amountIn = zeroForOne ? ceilDiv(amount1X64 << 64n, product) : (amount1X64 + U64) >> 64n;
  const amountOut = zeroForOne ? amount1X64 >> 64n : (amount1X64 << 64n) / product;
  return amountIn > U64 || amountOut > U64 ? undefined : { amountIn, amountOut };
}

/** `get_next_sqrt_price_from_input`, rounded so the price never passes the target. */
function nextSqrtPrice(sqrt: bigint, liquidity: bigint, amount: bigint, zeroForOne: boolean): bigint {
  if (amount === 0n) return sqrt;
  if (zeroForOne) {
    const numerator = liquidity << 64n;
    return ceilDiv(numerator * sqrt, numerator + amount * sqrt);
  }
  const next = sqrt + (amount << 64n) / liquidity;
  if (next > U128) throw new Stop('overflow');
  return next;
}

/** `compute_swap` for an exact input whose fee is taken from the input. */
function step(
  sqrt: bigint,
  target: bigint,
  liquidity: bigint,
  remaining: bigint,
  feeRate: bigint,
  zeroForOne: boolean,
) {
  const gross = (remaining * (FEE_DENOMINATOR - feeRate)) / FEE_DENOMINATOR;
  const atTarget = amountsBetween(target, sqrt, liquidity, zeroForOne);
  if (atTarget && gross >= atTarget.amountIn) {
    const fee = ceilDiv(atTarget.amountIn * feeRate, FEE_DENOMINATOR - feeRate);
    return { sqrtNext: target, ...atTarget, fee };
  }
  const sqrtNext = nextSqrtPrice(sqrt, liquidity, gross, zeroForOne);
  const moved = amountsBetween(sqrtNext, sqrt, liquidity, zeroForOne);
  if (!moved) throw new Stop('overflow');
  return { sqrtNext, ...moved, fee: remaining - moved.amountIn };
}

/** Whether the default bitmap marks the tick array that starts at `start`; the bitmap holds 16 words of 64 bits. */
function initializedArray(pool: ClmmPool, start: number, tickSpacing: number): boolean {
  const index = start / (TICKS_PER_ARRAY * tickSpacing) + BITMAP_CENTRE;
  if (!Number.isInteger(index) || index < 0 || index >= BITMAP_BITS) throw new Stop('unsupported');
  return (((pool.tickArrayBitmap[index >> 6] ?? 0n) >> BigInt(index & 63)) & 1n) === 1n;
}

/**
 * The next initialized tick a swap meets: at or below `tick` going down, above it going up. The pool's bitmap names
 * the arrays that hold ticks; one the caller did not supply stops the quote, never a guess.
 */
function nextTick(pool: ClmmPool, arrays: ReadonlyMap<number, TickArray>, tick: number, zeroForOne: boolean) {
  const span = TICKS_PER_ARRAY * pool.tickSpacing;
  let start = tickArrayStart(tick, pool.tickSpacing);
  for (let scanned = 0; scanned < BITMAP_BITS; scanned++, start += zeroForOne ? -span : span) {
    if (!initializedArray(pool, start, pool.tickSpacing)) continue;
    const array = arrays.get(start);
    if (!array) throw new Stop('missing-tick-array', start);
    const { ticks } = array;
    for (let i = zeroForOne ? ticks.length - 1 : 0; i >= 0 && i < ticks.length; i += zeroForOne ? -1 : 1) {
      const t = ticks[i];
      if (t && (scanned !== 0 || (zeroForOne ? t.tick <= tick : t.tick > tick))) return t;
    }
  }
  throw new Stop('unsupported');
}

/**
 * `swap` of the program for an exact input with the fee taken from the input, walking initialized ticks from the pool's
 * current price. `tickArrays` are the pool's tick arrays by start index. A pool with a dynamic fee, with the fee taken
 * from one token only, or a swap that meets limit orders or the bitmap's edge is `unsupported`, never an estimate.
 */
export function quoteExactInput(input: {
  pool: ClmmPool;
  config: ClmmConfig;
  tickArrays: ReadonlyMap<number, TickArray>;
  amountIn: bigint;
  zeroForOne: boolean;
  /** Unix timestamp in seconds. Swaps are enabled strictly after the pool opens. */
  now: bigint;
}): ClmmQuoteResult {
  const { pool, config, zeroForOne } = input;
  if ((pool.status & 0x10) !== 0 || input.now <= pool.openTime) return { ok: false, reason: 'inactive' };
  if (!Number.isSafeInteger(pool.tickSpacing) || pool.tickSpacing <= 0) return { ok: false, reason: 'unsupported' };
  if (pool.hasDynamicFee || pool.feeOn !== 0) return { ok: false, reason: 'unsupported' };
  if (input.amountIn <= 0n) return { ok: false, reason: 'zero-amount' };
  if (input.amountIn > U64) return { ok: false, reason: 'overflow' };

  const limit = zeroForOne ? MIN_SQRT_PRICE_X64 + 1n : MAX_SQRT_PRICE_X64 - 1n;
  const feeRate = BigInt(config.tradeFeeRate);
  let { sqrtPriceX64: sqrt, liquidity, tickCurrent: tick } = pool;
  let remaining = input.amountIn;
  let amountOut = 0n;
  let fee = 0n;
  let ticksCrossed = 0;
  try {
    while (remaining !== 0n && sqrt !== limit) {
      const next = nextTick(pool, input.tickArrays, tick, zeroForOne);
      if (next.hasLimitOrders) return { ok: false, reason: 'unsupported' };
      const tickNext = Math.min(Math.max(next.tick, MIN_TICK), MAX_TICK);
      const sqrtOfTick = sqrtPriceAtTick(tickNext);
      const target = bound(sqrtOfTick, limit, zeroForOne);
      const result = step(sqrt, target, liquidity, remaining, feeRate, zeroForOne);
      remaining -= result.amountIn + result.fee;
      amountOut += result.amountOut;
      fee += result.fee;
      if (result.sqrtNext === sqrtOfTick) {
        if (next.liquidityGross > 0n) {
          liquidity += zeroForOne ? -next.liquidityNet : next.liquidityNet;
          if (liquidity < 0n || liquidity > U128) throw new Stop('overflow');
        }
        tick = zeroForOne ? tickNext - 1 : tickNext;
        ticksCrossed++;
      } else if (result.sqrtNext !== sqrt) {
        tick = tickAtSqrtPrice(result.sqrtNext);
      }
      if (result.sqrtNext === sqrt && remaining !== 0n && result.sqrtNext !== target) throw new Stop('overflow');
      sqrt = result.sqrtNext;
    }
  } catch (error) {
    if (error instanceof Stop)
      return {
        ok: false,
        reason: error.failure,
        ...(error.start === undefined ? {} : { tickArrayStart: error.start }),
      };
    if (error instanceof RangeError) return { ok: false, reason: 'overflow' };
    throw error;
  }
  return {
    ok: true,
    quote: {
      amountIn: input.amountIn - remaining,
      amountOut,
      fee,
      sqrtPriceX64: sqrt,
      tickCurrent: tick,
      liquidity,
      ticksCrossed,
    },
  };
}
