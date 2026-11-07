import { createRatio, type Ratio } from '@invictus/core';

const SCALE = 64n;
const ONE = 1n << SCALE;
const U128_MAX = (1n << 128n) - 1n;
/** The program's bound: 19 exponent bits; a bin id of 2^19 or more overflows Q64.64. */
const MAX_EXPONENT = 0x80000;
const EXPONENT_BITS = 19;

const mulShr = (x: bigint, y: bigint): bigint | undefined => {
  const product = x * y;
  return product > U128_MAX ? undefined : product >> SCALE;
};

/** `base^exp` in Q64.64, a port of the program's `pow` (binary exponentiation, truncating, inverting by u128::MAX / x). */
function pow(base: bigint, exp: number): bigint | undefined {
  if (exp === 0) return ONE;
  let invert = exp < 0;
  const bits = Math.abs(exp);
  if (bits >= MAX_EXPONENT) return undefined;
  let squared = base;
  let result = ONE;
  // Starting from a base below one keeps every square inside 128 bits.
  if (squared >= result) {
    squared = U128_MAX / squared;
    invert = !invert;
  }
  for (let bit = 0; bit < EXPONENT_BITS; bit++) {
    if ((bits >> bit) & 1) {
      const next = mulShr(result, squared);
      if (next === undefined) return undefined;
      result = next;
    }
    if (bit < EXPONENT_BITS - 1) {
      const next = mulShr(squared, squared);
      if (next === undefined) return undefined;
      squared = next;
    }
  }
  if (result === 0n) return undefined;
  return invert ? U128_MAX / result : result;
}

/**
 * The price of bin `binId` as the program computes it: token Y per token X in base units, Q64.64
 * (`(1 + binStep / 10000) ^ binId`). Undefined where the program fails (an id past ±2^19 − 1).
 */
export function binPrice(binId: number, binStep: number): bigint | undefined {
  if (!Number.isInteger(binId) || !Number.isInteger(binStep) || binStep < 1 || binStep > 0xffff)
    throw new RangeError('Invalid bin');
  return pow(ONE + (BigInt(binStep) << SCALE) / 10_000n, binId);
}

/** Token Y per token X in whole tokens, exact from the Q64.64 bin price. */
export function binPriceToPrice(price: bigint, decimalsX: number, decimalsY: number): Ratio {
  if (price <= 0n) throw new RangeError('Price must be positive');
  const scale = decimalsX - decimalsY;
  return createRatio(price * 10n ** BigInt(Math.max(scale, 0)), ONE * 10n ** BigInt(Math.max(-scale, 0)));
}
