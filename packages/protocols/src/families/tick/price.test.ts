import { compareRatios, createRatio, formatRatio, parseRatio } from '@invictus/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { priceToSqrtPrice, priceToTick, sqrtPriceToPrice, tickToPrice } from './price.ts';
import { MAX_TICK, MIN_TICK, tickToSqrtPrice } from './sqrt-price.ts';

describe('sqrtPriceToPrice', () => {
  it('is 1 at tick 0 for equal decimals and applies the decimals difference', () => {
    expect(tickToPrice(0, 18, 18)).toEqual(createRatio(1n, 1n));
    expect(tickToPrice(0, 18, 6)).toEqual(createRatio(10n ** 12n, 1n));
    expect(tickToPrice(0, 6, 18)).toEqual(createRatio(1n, 10n ** 12n));
  });

  it('prices a recorded pool state exactly', () => {
    const price = sqrtPriceToPrice(3876726409386208396353915n, 18, 6);
    expect(formatRatio(price, 6, 'floor')).toBe('2394.259052');
    expect(price).toEqual(createRatio(3876726409386208396353915n ** 2n * 10n ** 12n, 1n << 192n));
  });

  it('refuses a zero sqrt price and invalid decimals', () => {
    expect(() => sqrtPriceToPrice(0n, 18, 18)).toThrow(RangeError);
    expect(() => tickToPrice(0, -1, 18)).toThrow(RangeError);
    expect(() => tickToPrice(0, 18, 1.5)).toThrow(RangeError);
  });
});

describe('priceToSqrtPrice', () => {
  it('refuses a price outside the tick range', () => {
    expect(() => priceToSqrtPrice(parseRatio('0'), 18, 18)).toThrow(RangeError);
    expect(() => priceToSqrtPrice(createRatio(10n ** 40n, 1n), 18, 18)).toThrow(RangeError);
  });
});

describe('properties', () => {
  const tick = fc.integer({ min: MIN_TICK, max: MAX_TICK });
  const decimals = fc.integer({ min: 0, max: 24 });

  it.each([MIN_TICK, MAX_TICK])('round-trips the extreme tick %i', (extreme) => {
    expect(priceToTick(tickToPrice(extreme, 18, 6), 18, 6)).toBe(extreme);
  });

  it('price from tick and tick from price round-trip over the full tick range', () => {
    fc.assert(
      fc.property(tick, decimals, decimals, (t, d0, d1) => priceToTick(tickToPrice(t, d0, d1), d0, d1) === t),
      { numRuns: 1000 },
    );
  });

  it('a price between two ticks gives the lower tick', () => {
    fc.assert(
      fc.property(fc.integer({ min: -500000, max: 500000 }), decimals, decimals, fc.nat(1000), (t, d0, d1, k) => {
        const lower = tickToPrice(t, d0, d1);
        const upper = tickToPrice(t + 1, d0, d1);
        const midpoint = createRatio(
          lower.numerator * upper.denominator * BigInt(1000 - k) + upper.numerator * lower.denominator * BigInt(k),
          lower.denominator * upper.denominator * 1000n,
        );
        return k < 1000 && compareRatios(midpoint, upper) < 0 ? priceToTick(midpoint, d0, d1) === t : true;
      }),
      { numRuns: 500 },
    );
  });

  it('sqrt price to price to sqrt price is exact', () => {
    fc.assert(
      fc.property(tick, decimals, decimals, (t, d0, d1) => {
        const p = tickToSqrtPrice(t);
        return priceToSqrtPrice(sqrtPriceToPrice(p, d0, d1), d0, d1) === p;
      }),
      { numRuns: 500 },
    );
  });
});
