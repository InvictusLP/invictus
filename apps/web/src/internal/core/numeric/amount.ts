import { formatDecimal, MAX_DECIMAL_INPUT_LENGTH, validateDecimals } from './decimal.ts';
import type { Ratio } from './ratio.ts';
import { divideRounded, type Rounding } from './rounding.ts';

declare const amountBrand: unique symbol;
export type Amount = Readonly<{ atoms: bigint; decimals: number; [amountBrand]: true }>;

export function createAmount(atoms: bigint, decimals: number): Amount {
  if (typeof atoms !== 'bigint') throw new TypeError('Amount atoms must be bigint');
  if (atoms < 0n) throw new RangeError('Negative amount');
  validateDecimals(decimals);
  return Object.freeze({ atoms, decimals }) as Amount;
}
export function addAmounts(left: Amount, right: Amount): Amount {
  if (left.decimals !== right.decimals) throw new RangeError('Amount decimals differ');
  return createAmount(left.atoms + right.atoms, left.decimals);
}
export function subtractAmounts(left: Amount, right: Amount): Amount {
  if (left.decimals !== right.decimals) throw new RangeError('Amount decimals differ');
  return createAmount(left.atoms - right.atoms, left.decimals);
}
export function multiplyAmount(amount: Amount, ratio: Ratio, rounding: Rounding): Amount {
  if (ratio.numerator < 0n) throw new RangeError('Negative amount multiplier');
  return createAmount(divideRounded(amount.atoms * ratio.numerator, ratio.denominator, rounding), amount.decimals);
}
export function rescaleAmount(amount: Amount, decimals: number, rounding: Rounding): Amount {
  validateDecimals(decimals);
  // One conversion boundary: no intermediate rounding, even across large scales.
  return createAmount(
    divideRounded(amount.atoms * 10n ** BigInt(decimals), 10n ** BigInt(amount.decimals), rounding),
    decimals,
  );
}
export function parseAmount(text: string, decimals: number): Amount {
  validateDecimals(decimals);
  if (typeof text !== 'string' || text.length > MAX_DECIMAL_INPUT_LENGTH)
    throw new RangeError('Decimal input exceeds maximum length');
  if (text.trim() !== text || !/^[0-9]+(?:\.[0-9]+)?$/.test(text)) throw new TypeError('Invalid decimal amount');
  const fraction = text.split('.')[1] ?? '';
  if (fraction.length > decimals) throw new RangeError('Amount precision exceeds decimals');
  return createAmount(BigInt(text.replace('.', '')) * 10n ** BigInt(decimals - fraction.length), decimals);
}
export function formatAmount(amount: Amount): string {
  return formatDecimal(amount.atoms, amount.decimals);
}
