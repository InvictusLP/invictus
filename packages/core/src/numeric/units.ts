// A token amount on the wire (ADR-0024): its base units as a decimal integer string, read beside the token's
// decimals. `1.5` USDC (6 decimals) travels as `1500000`. Prices, USD and percents are decimal text instead.
import { type Amount, createAmount } from './amount.ts';
import { validateDecimals } from './decimal.ts';

/** Base units: a nonnegative integer without leading zeros, at most the 78 digits of a uint256. */
export const UNITS_PATTERN = /^(?:0|[1-9][0-9]{0,77})$/;
const UINT256_MAX = 2n ** 256n - 1n;

export function fromUnits(text: string, decimals: number): Amount {
  validateDecimals(decimals);
  if (typeof text !== 'string' || !UNITS_PATTERN.test(text)) throw new TypeError('Invalid base units');
  const atoms = BigInt(text);
  if (atoms > UINT256_MAX) throw new RangeError('Base units exceed uint256');
  return createAmount(atoms, decimals);
}

export function toUnits(amount: Amount): string {
  if (amount.atoms > UINT256_MAX) throw new RangeError('Base units exceed uint256');
  return amount.atoms.toString();
}

/** Whether `text` is base units that fit a uint256. */
export function isUnits(text: string): boolean {
  return typeof text === 'string' && UNITS_PATTERN.test(text) && BigInt(text) <= UINT256_MAX;
}
