import { createRatio, type Ratio } from '@invictus/core';
import { MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, sqrtPriceToTick, tickToSqrtPrice } from './sqrt-price.ts';

const Q192 = 1n << 192n;

function validateDecimals(decimals0: number, decimals1: number): void {
  for (const decimals of [decimals0, decimals1])
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) throw new RangeError('Invalid token decimals');
}

/** The greatest integer whose square is not above `value`. */
export function integerSquareRoot(value: bigint): bigint {
  if (value < 2n) return value;
  let x = 1n << BigInt((value.toString(2).length + 1) >> 1);
  for (let next = (x + value / x) >> 1n; next < x; next = (x + value / x) >> 1n) x = next;
  return x;
}

/** Token1 per token0 in whole tokens, exact: sqrtP² / 2^192 × 10^(decimals0 − decimals1). */
export function sqrtPriceToPrice(sqrtPrice: bigint, decimals0: number, decimals1: number): Ratio {
  validateDecimals(decimals0, decimals1);
  if (typeof sqrtPrice !== 'bigint' || sqrtPrice <= 0n) throw new RangeError('Sqrt price must be positive');
  const scale = decimals0 - decimals1;
  return createRatio(
    sqrtPrice * sqrtPrice * 10n ** BigInt(Math.max(scale, 0)),
    Q192 * 10n ** BigInt(Math.max(-scale, 0)),
  );
}

export function tickToPrice(tick: number, decimals0: number, decimals1: number): Ratio {
  return sqrtPriceToPrice(tickToSqrtPrice(tick), decimals0, decimals1);
}

/** The sqrt price whose square is the greatest not above `price`; the price of MAX_TICK itself is accepted. */
export function priceToSqrtPrice(price: Ratio, decimals0: number, decimals1: number): bigint {
  validateDecimals(decimals0, decimals1);
  const scale = decimals1 - decimals0;
  const raw =
    (price.numerator * Q192 * 10n ** BigInt(Math.max(scale, 0))) /
    (price.denominator * 10n ** BigInt(Math.max(-scale, 0)));
  const sqrtPrice = integerSquareRoot(raw);
  if (sqrtPrice < MIN_SQRT_PRICE || sqrtPrice > MAX_SQRT_PRICE) throw new RangeError('Price out of range');
  return sqrtPrice;
}

/** The greatest tick whose price is at most `price`. A pool's own tick stays below MAX_TICK; a price may sit on it. */
export function priceToTick(price: Ratio, decimals0: number, decimals1: number): number {
  const sqrtPrice = priceToSqrtPrice(price, decimals0, decimals1);
  return sqrtPrice === MAX_SQRT_PRICE ? MAX_TICK : sqrtPriceToTick(sqrtPrice);
}
