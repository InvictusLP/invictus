// Fixed-point arithmetic on bigint: exact, with the rounding stated at every division.

export const Q96 = 2n ** 96n;
export const Q128 = 2n ** 128n;

export type Rounding = 'down' | 'up';

/** `a * b / denominator` without intermediate loss, for non-negative operands. */
export function mulDiv(a: bigint, b: bigint, denominator: bigint, rounding: Rounding = 'down'): bigint {
  if (a < 0n || b < 0n) throw new RangeError('mulDiv takes non-negative operands');
  if (denominator <= 0n) throw new RangeError('mulDiv needs a positive denominator');
  const product = a * b;
  const quotient = product / denominator;
  return rounding === 'up' && quotient * denominator !== product ? quotient + 1n : quotient;
}

/**
 * The exact decimal expansion of `numerator / denominator`, cut toward zero after `digits` fraction digits, without
 * trailing zeros. For display and the wire; arithmetic stays on the integers.
 */
export function toDecimalString(numerator: bigint, denominator: bigint, digits: number): string {
  if (denominator === 0n) throw new RangeError('division by zero');
  if (!Number.isInteger(digits) || digits < 0)
    throw new RangeError(`digits must be a non-negative integer, got ${digits}`);
  const negative = numerator < 0n !== denominator < 0n && numerator !== 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const scaled = (n * 10n ** BigInt(digits)) / d;
  const text = scaled.toString().padStart(digits + 1, '0');
  const whole = text.slice(0, text.length - digits);
  const fraction = text.slice(text.length - digits).replace(/0+$/, '');
  const body = `${whole}${fraction ? `.${fraction}` : ''}`;
  return negative && body !== '0' ? `-${body}` : body;
}
