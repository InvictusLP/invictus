import { formatDecimal, MAX_DECIMAL_INPUT_LENGTH, validateDecimals } from './decimal.ts';
import { divideRounded, type Rounding } from './rounding.ts';

declare const ratioBrand: unique symbol;
export type Ratio = Readonly<{ numerator: bigint; denominator: bigint; [ratioBrand]: true }>;

export function createRatio(numerator: bigint, denominator: bigint): Ratio {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint')
    throw new TypeError('Ratio components must be bigint');
  if (denominator === 0n) throw new RangeError('Zero denominator');
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  return Object.freeze({ numerator: numerator / a, denominator: denominator / a }) as Ratio;
}

export function addRatios(left: Ratio, right: Ratio): Ratio {
  return createRatio(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}
export function subtractRatios(left: Ratio, right: Ratio): Ratio {
  return createRatio(
    left.numerator * right.denominator - right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}
export function multiplyRatios(left: Ratio, right: Ratio): Ratio {
  return createRatio(left.numerator * right.numerator, left.denominator * right.denominator);
}
export function divideRatios(left: Ratio, right: Ratio): Ratio {
  return createRatio(left.numerator * right.denominator, left.denominator * right.numerator);
}
export function compareRatios(left: Ratio, right: Ratio): -1 | 0 | 1 {
  const difference = left.numerator * right.denominator - right.numerator * left.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function parseRatio(text: string): Ratio {
  if (typeof text !== 'string' || text.length > MAX_DECIMAL_INPUT_LENGTH)
    throw new RangeError('Decimal input exceeds maximum length');
  if (!/^-?[0-9]+(?:\.[0-9]+)?$/.test(text) || text.includes('\n')) throw new TypeError('Invalid decimal ratio');
  const fractional = text.split('.')[1] ?? '';
  return createRatio(BigInt(text.replace('.', '')), 10n ** BigInt(fractional.length));
}
export function formatRatio(ratio: Ratio, decimals: number, rounding: Rounding): string {
  validateDecimals(decimals);
  return formatDecimal(divideRounded(ratio.numerator * 10n ** BigInt(decimals), ratio.denominator, rounding), decimals);
}
