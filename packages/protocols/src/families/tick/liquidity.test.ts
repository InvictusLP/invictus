import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { oracleMulDiv } from '../../../tests/oracle.ts';
import { amount0Delta, amount1Delta, inRange } from './liquidity.ts';
import { MAX_SQRT_PRICE, MIN_SQRT_PRICE } from './sqrt-price.ts';

const sqrtPrice = fc.bigInt({ min: MIN_SQRT_PRICE, max: MAX_SQRT_PRICE });
const liquidity = fc.bigInt({ min: 0n, max: (1n << 128n) - 1n });

describe('amount deltas', () => {
  it('rounds in the named direction', () => {
    const lower = 1n << 96n;
    const upper = (3n << 96n) / 2n;
    expect(amount1Delta(lower, upper, 3n, false)).toBe(1n);
    expect(amount1Delta(lower, upper, 3n, true)).toBe(2n);
    expect(amount0Delta(lower, upper, 2n, false)).toBe(0n);
    expect(amount0Delta(lower, upper, 2n, true)).toBe(1n);
  });

  it('is symmetric in the two prices and zero for equal prices or no liquidity', () => {
    expect(amount0Delta(5n << 96n, 3n << 96n, 10n ** 18n, false)).toBe(
      amount0Delta(3n << 96n, 5n << 96n, 10n ** 18n, false),
    );
    expect(amount1Delta(7n, 7n, 10n ** 18n, true)).toBe(0n);
    expect(amount0Delta(1n << 96n, 2n << 96n, 0n, true)).toBe(0n);
  });

  it('refuses a zero price and liquidity outside uint128', () => {
    expect(() => amount0Delta(0n, 1n, 1n, false)).toThrow(RangeError);
    expect(() => amount1Delta(1n, 2n, 1n << 128n, false)).toThrow(RangeError);
    expect(() => amount1Delta(1n, 2n, -1n, false)).toThrow(RangeError);
  });
});

describe('properties', () => {
  it('amount0 equals the one-division oracle', () => {
    fc.assert(
      fc.property(sqrtPrice, sqrtPrice, liquidity, fc.boolean(), (a, b, l, roundUp) => {
        const [lower, upper] = a < b ? [a, b] : [b, a];
        return amount0Delta(a, b, l, roundUp) === oracleMulDiv(l << 96n, upper - lower, upper * lower, roundUp);
      }),
      { numRuns: 2000 },
    );
  });

  it('amount1 equals the one-division oracle', () => {
    fc.assert(
      fc.property(sqrtPrice, sqrtPrice, liquidity, fc.boolean(), (a, b, l, roundUp) => {
        const [lower, upper] = a < b ? [a, b] : [b, a];
        return amount1Delta(a, b, l, roundUp) === oracleMulDiv(l, upper - lower, 1n << 96n, roundUp);
      }),
      { numRuns: 2000 },
    );
  });

  it('rounding up exceeds rounding down by at most one', () => {
    fc.assert(
      fc.property(sqrtPrice, sqrtPrice, liquidity, (a, b, l) => {
        const gap0 = amount0Delta(a, b, l, true) - amount0Delta(a, b, l, false);
        const gap1 = amount1Delta(a, b, l, true) - amount1Delta(a, b, l, false);
        return gap0 >= 0n && gap0 <= 1n && gap1 >= 0n && gap1 <= 1n;
      }),
    );
  });
});

describe('inRange', () => {
  it('includes the lower tick and excludes the upper', () => {
    expect(inRange(-10, -10, 10)).toBe(true);
    expect(inRange(9, -10, 10)).toBe(true);
    expect(inRange(10, -10, 10)).toBe(false);
    expect(inRange(-11, -10, 10)).toBe(false);
  });
});
