import { createRatio, type Ratio } from '@invictus/core';

const SCALE_OFFSET = 128n;
const SCALE = 1n << SCALE_OFFSET;
const MAX_UINT256 = (1n << 256n) - 1n;
const BASIS_POINTS = 10_000n;
/** An id is the real exponent plus this shift; the contract's power function accepts an exponent below 2^20. */
const ID_SHIFT = 1 << 23;
const MAX_EXPONENT = 0x100000;

/**
 * The price of a bin as the contract holds it: `(1 + binStep / 10000)^(id - 2^23)` in 128.128 binary fixed point,
 * token Y (token1) per token X (token0) in base units. The power is the contract's: squares truncated to 128 bits,
 * the base inverted first when it is above one (always), so the last bits agree with the chain.
 */
export function binPriceX128(id: number, binStep: number): bigint {
  if (!Number.isInteger(id) || id < 0 || id > 0xffffff) throw new RangeError('Bin id out of range');
  if (!Number.isInteger(binStep) || binStep < 1 || binStep > 0xffff) throw new RangeError('Bin step out of range');
  const exponent = id - ID_SHIFT;
  if (exponent === 0) return SCALE;
  const power = Math.abs(exponent);
  if (power >= MAX_EXPONENT) throw new RangeError('Bin id is outside the range the contract can price');
  const base = SCALE + (BigInt(binStep) << SCALE_OFFSET) / BASIS_POINTS;
  // The base is above one, so the contract works on its reciprocal and inverts the result for a positive exponent.
  let squared = MAX_UINT256 / base;
  let result = SCALE;
  for (let bit = 1; bit < MAX_EXPONENT; bit <<= 1) {
    if (power & bit) result = (result * squared) >> SCALE_OFFSET;
    squared = (squared * squared) >> SCALE_OFFSET;
  }
  if (result === 0n) throw new RangeError('Bin price underflows');
  return exponent > 0 ? MAX_UINT256 / result : result;
}

/** A bin's price as whole token1 per whole token0, exact, with both decimals applied. */
export function binPrice(id: number, binStep: number, decimals0: number, decimals1: number): Ratio {
  for (const decimals of [decimals0, decimals1])
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) throw new RangeError('Invalid token decimals');
  return createRatio(binPriceX128(id, binStep) * 10n ** BigInt(decimals0), SCALE * 10n ** BigInt(decimals1));
}
