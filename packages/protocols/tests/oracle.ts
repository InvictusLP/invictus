// Naive exact references for the pool math: the definition of each function with no shortcut.
import { tickToSqrtPrice } from '../src/families/tick/sqrt-price.ts';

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
