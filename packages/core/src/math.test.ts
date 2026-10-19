import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mulDiv, Q96, Q128, toDecimalString } from './math.ts';

const uint256 = fc.bigInt({ min: 0n, max: 2n ** 256n - 1n });
const positive = fc.bigInt({ min: 1n, max: 2n ** 256n - 1n });

describe('mulDiv', () => {
  it('rounds down to the floor and up to the ceiling of the exact quotient', () => {
    fc.assert(
      fc.property(uint256, uint256, positive, (a, b, d) => {
        const down = mulDiv(a, b, d);
        const up = mulDiv(a, b, d, 'up');
        const exact = a * b;
        return down * d <= exact && exact < (down + 1n) * d && up - down === (exact % d === 0n ? 0n : 1n);
      }),
    );
  });

  it('keeps precision a float would lose: fees on a 2^96 price', () => {
    expect(mulDiv(Q96 + 1n, Q128, Q96)).toBe(Q128 + Q128 / Q96);
    expect(mulDiv(1n, 1n, 3n, 'up')).toBe(1n);
    expect(mulDiv(3n, 1n, 3n, 'up')).toBe(1n);
  });

  it('refuses negative operands and a non-positive denominator', () => {
    expect(() => mulDiv(-1n, 1n, 1n)).toThrow(RangeError);
    expect(() => mulDiv(1n, -1n, 1n)).toThrow(RangeError);
    expect(() => mulDiv(1n, 1n, 0n)).toThrow(RangeError);
  });
});

describe('toDecimalString', () => {
  it('cuts toward zero and drops trailing zeros', () => {
    expect(toDecimalString(1n, 3n, 4)).toBe('0.3333');
    expect(toDecimalString(2n, 3n, 4)).toBe('0.6666');
    expect(toDecimalString(-2n, 3n, 2)).toBe('-0.66');
    expect(toDecimalString(2n, -3n, 2)).toBe('-0.66');
    expect(toDecimalString(-2n, -3n, 2)).toBe('0.66');
    expect(toDecimalString(10n, 4n, 5)).toBe('2.5');
    expect(toDecimalString(7n, 1n, 0)).toBe('7');
  });

  it('never shows a negative zero', () => {
    expect(toDecimalString(-1n, 1000n, 2)).toBe('0');
    expect(toDecimalString(0n, -5n, 2)).toBe('0');
  });

  it('agrees with the integer quotient when no fraction digits are asked', () => {
    fc.assert(
      fc.property(
        fc.bigInt(),
        positive,
        (n, d) => toDecimalString(n, d, 0) === (n / d).toString().replace(/^-0$/, '0'),
      ),
    );
  });

  it('refuses a zero denominator and impossible digit counts', () => {
    expect(() => toDecimalString(1n, 0n, 2)).toThrow(RangeError);
    expect(() => toDecimalString(1n, 1n, -1)).toThrow(RangeError);
    expect(() => toDecimalString(1n, 1n, 0.5)).toThrow(RangeError);
  });
});
