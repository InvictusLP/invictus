// Bounds parser work, not the monetary magnitude represented by the decimal.
export const MAX_DECIMAL_INPUT_LENGTH = 1024;

// Internal decimal primitives shared by amount and ratio; not public barrel exports.
export function validateDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36)
    throw new RangeError('Decimals must be an integer from 0 through 36');
}
export function formatDecimal(integer: bigint, decimals: number): string {
  const negative = integer < 0n;
  const digits = (negative ? -integer : integer).toString().padStart(decimals + 1, '0');
  return `${negative ? '-' : ''}${decimals === 0 ? digits : `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`}`;
}
