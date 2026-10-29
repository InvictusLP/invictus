// Exact amounts and ratios on bigint, and rounding with a direction the caller must name. No floating point.
export type Rounding = 'floor' | 'ceil' | 'toward-zero' | 'away-from-zero';

export function divideRounded(numerator: bigint, denominator: bigint, rounding: Rounding): bigint {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint')
    throw new TypeError('Integer operands must be bigint');
  if (denominator === 0n) throw new RangeError('Zero denominator');
  if (!['floor', 'ceil', 'toward-zero', 'away-from-zero'].includes(rounding))
    throw new TypeError('Explicit rounding direction required');
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  const quotient = numerator / denominator;
  if (numerator % denominator === 0n) return quotient;
  switch (rounding) {
    case 'floor':
      return numerator < 0n ? quotient - 1n : quotient;
    case 'ceil':
      return numerator > 0n ? quotient + 1n : quotient;
    case 'toward-zero':
      return quotient;
    case 'away-from-zero':
      return quotient + (numerator < 0n ? -1n : 1n);
  }
}
