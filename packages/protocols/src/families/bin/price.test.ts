import { createRatio } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { binPrice, binPriceX128 } from './price.ts';

const SCALE = 1n << 128n;
const SHIFT = 1 << 23;

/** The exact rational (1 + step / 10000)^n as a 128.128 value, rounded down: the oracle for small exponents. */
const exact = (n: number, step: number): bigint =>
  n >= 0
    ? (SCALE * (10_000n + BigInt(step)) ** BigInt(n)) / 10_000n ** BigInt(n)
    : (SCALE * 10_000n ** BigInt(-n)) / (10_000n + BigInt(step)) ** BigInt(-n);

describe('binPriceX128', () => {
  it('is one at the id the exponent is measured from', () => {
    expect(binPriceX128(SHIFT, 25)).toBe(SCALE);
  });

  it('is one step above or below at a neighbouring id', () => {
    expect(binPriceX128(SHIFT + 1, 25)).toBe(SCALE + SCALE / 400n);
    // The contract inverts the reciprocal base, so the lower neighbour is its truncated reciprocal base.
    const reciprocal = ((1n << 256n) - 1n) / (SCALE + SCALE / 400n);
    expect(binPriceX128(SHIFT - 1, 25)).toBe(reciprocal);
  });

  it('agrees with the exact power to 1e-30 over small exponents and rises with the id', () => {
    for (const step of [1, 10, 25, 50, 100]) {
      let last = 0n;
      for (let n = -40; n <= 40; n++) {
        const got = binPriceX128(SHIFT + n, step);
        const want = exact(n, step);
        const gap = got > want ? got - want : want - got;
        expect(gap * 10n ** 30n).toBeLessThanOrEqual(want);
        expect(got).toBeGreaterThan(last);
        last = got;
      }
    }
  });

  it('refuses an id the contract cannot price and a step outside its field', () => {
    expect(() => binPriceX128(SHIFT + 0x100000, 25)).toThrow(RangeError);
    expect(() => binPriceX128(SHIFT - 0x100000, 25)).toThrow(RangeError);
    expect(() => binPriceX128(0x1000000, 25)).toThrow(RangeError);
    expect(() => binPriceX128(SHIFT, 0)).toThrow(RangeError);
    expect(() => binPriceX128(SHIFT, 0x10000)).toThrow(RangeError);
  });
});

describe('binPrice', () => {
  it('applies both decimals to the raw price', () => {
    // A raw price of one is 10^12 whole token1 per whole token0 when token0 has 12 more decimals.
    expect(binPrice(SHIFT, 25, 18, 6)).toEqual(createRatio(10n ** 12n, 1n));
  });
});
