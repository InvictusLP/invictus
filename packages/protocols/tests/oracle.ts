// Naive exact references for the pool math: the definition of each function with no shortcut.
import { MAX_TICK, MIN_TICK, tickToSqrtPrice } from '../src/families/tick/sqrt-price.ts';

function floorSqrt(value: bigint): bigint {
  let low = 0n;
  let high = 1n << BigInt((value.toString(2).length >> 1) + 1);
  while (low < high) {
    const mid = (low + high + 1n) >> 1n;
    if (mid * mid <= value) low = mid;
    else high = mid - 1n;
  }
  return low;
}

/** floor(sqrt(1.0001^tick) · 2^96), from the exact rational 10001^tick / 10000^tick. */
export function exactSqrtPrice(tick: number): bigint {
  const n = BigInt(Math.abs(tick));
  const [up, down] = tick >= 0 ? [10001n, 10000n] : [10000n, 10001n];
  return floorSqrt(((up ** n) << 192n) / down ** n);
}

/** The greatest tick whose sqrt price is at most `sqrtPrice`, by bisection on the forward function. */
export function oracleTick(sqrtPrice: bigint): number {
  let low = -887272;
  let high = 887272;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (tickToSqrtPrice(mid) <= sqrtPrice) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** ceil or floor of a · b / c in one division, for non-negative operands. */
export function oracleMulDiv(a: bigint, b: bigint, c: bigint, roundUp: boolean): bigint {
  return roundUp ? (a * b + c - 1n) / c : (a * b) / c;
}

const Q96 = 1n << 96n;
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** One swap step from the closed form of the new price, clamped to the target; no early-exit branches. */
export function oracleSwapStep(current: bigint, target: bigint, liquidity: bigint, remaining: bigint, fee: number) {
  const zeroForOne = current >= target;
  const f = BigInt(fee);
  const exactIn = remaining >= 0n;
  const l96 = liquidity << 96n;
  const [from, to] = zeroForOne ? [target, current] : [current, target];
  const capacity0 = (up: boolean) => oracleMulDiv(l96, to - from, to * from, up);
  const capacity1 = (up: boolean) => oracleMulDiv(liquidity, to - from, Q96, up);
  // The range is crossed when it holds no more than what is asked: input rounded up, output rounded down.
  let sqrtPrice = target;
  if (exactIn) {
    const a = (remaining * (1_000_000n - f)) / 1_000_000n;
    const capacity = zeroForOne ? capacity0(true) : capacity1(true);
    if (a < capacity)
      sqrtPrice = zeroForOne ? ceilDiv(l96 * current, l96 + a * current) : current + (a << 96n) / liquidity;
  } else {
    const a = -remaining;
    const capacity = zeroForOne ? capacity1(false) : capacity0(false);
    if (a < capacity)
      sqrtPrice = zeroForOne ? current - ceilDiv(a << 96n, liquidity) : ceilDiv(l96 * current, l96 - a * current);
  }
  const [lo, hi] = zeroForOne ? [sqrtPrice, current] : [current, sqrtPrice];
  const moved0 = oracleMulDiv(liquidity << 96n, hi - lo, hi * lo, true);
  const moved1 = oracleMulDiv(liquidity, hi - lo, Q96, true);
  const out0 = oracleMulDiv(liquidity << 96n, hi - lo, hi * lo, false);
  const out1 = oracleMulDiv(liquidity, hi - lo, Q96, false);
  const amountIn = zeroForOne ? moved0 : moved1;
  let amountOut = zeroForOne ? out1 : out0;
  if (!exactIn && amountOut > -remaining) amountOut = -remaining;
  const feeAmount = exactIn && sqrtPrice !== target ? remaining - amountIn : ceilDiv(amountIn * f, 1_000_000n - f);
  return { sqrtPrice, amountIn, amountOut, feeAmount };
}

/**
 * A swap that finds the next initialised tick by scanning integers over a map of net liquidity (no sorted list, no
 * binary search, no index), and steps with the closed-form oracle.
 */
export function oracleSwap(
  start: { sqrtPrice: bigint; tick: number; liquidity: bigint },
  nets: ReadonlyMap<number, bigint>,
  fee: number,
  zeroForOne: boolean,
  amountSpecified: bigint,
  limit: bigint,
) {
  let { sqrtPrice, tick, liquidity } = start;
  let remaining = amountSpecified;
  let amountIn = 0n;
  let amountOut = 0n;
  while (remaining !== 0n && sqrtPrice !== limit) {
    let tickNext = zeroForOne ? tick : tick + 1;
    // The tests place every tick within a thousand of zero; past that there is none.
    while (!nets.has(tickNext) && Math.abs(tickNext) <= 1000) tickNext += zeroForOne ? -1 : 1;
    if (!nets.has(tickNext)) tickNext = zeroForOne ? MIN_TICK : MAX_TICK;
    const boundary = tickToSqrtPrice(tickNext);
    const target = (zeroForOne ? boundary < limit : boundary > limit) ? limit : boundary;
    const step = oracleSwapStep(sqrtPrice, target, liquidity, remaining, fee);
    amountIn += step.amountIn + step.feeAmount;
    amountOut += step.amountOut;
    remaining += amountSpecified > 0n ? -(step.amountIn + step.feeAmount) : step.amountOut;
    sqrtPrice = step.sqrtPrice;
    if (sqrtPrice === boundary) {
      const net = nets.get(tickNext) ?? 0n;
      liquidity += zeroForOne ? -net : net;
      tick = zeroForOne ? tickNext - 1 : tickNext;
    } else {
      tick = oracleTick(sqrtPrice);
    }
  }
  return { sqrtPrice, tick, liquidity, amountIn, amountOut };
}
