import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { binPrice, binPriceToPrice } from './price.ts';

const ONE = 1n << 64n;

/** The definition: floor((10000 + step)^id · 2^64 / 10000^id), exact rationals, no shortcut. */
function exactPrice(id: number, step: number): bigint {
  const n = BigInt(Math.abs(id));
  const [up, down] = id >= 0 ? [10_000n + BigInt(step), 10_000n] : [10_000n, 10_000n + BigInt(step)];
  return (up ** n * ONE) / down ** n;
}

describe('binPrice', () => {
  it('is one at bin zero', () => {
    expect(binPrice(0, 25)).toBe(ONE);
  });

  it('matches the exact power to 2^-30 of its value, the truncation of its squarings (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -60_000, max: 60_000 }), fc.integer({ min: 1, max: 100 }), (id, step) => {
        // Prices from 2^-20 to 2^20: past that the program's own truncation grows (it inverts a tiny result).
        fc.pre(Math.abs(id) * Math.log1p(step / 10_000) < 13.8);
        const got = binPrice(id, step);
        const exact = exactPrice(id, step);
        // The program gives up where the price rounds to zero in Q64.64.
        if (got === undefined) return exact < 1n << 16n;
        const diff = got > exact ? got - exact : exact - got;
        return diff <= (exact >> 30n) + 2n;
      }),
      { numRuns: 300 },
    );
  });

  it('is monotonic in the bin id', () => {
    fc.assert(
      fc.property(fc.integer({ min: -40_000, max: 39_999 }), fc.integer({ min: 1, max: 50 }), (id, step) => {
        const a = binPrice(id, step);
        const b = binPrice(id + 1, step);
        return a === undefined || b === undefined || a <= b;
      }),
      { numRuns: 200 },
    );
  });

  it('fails where the program does: an exponent of 2^19 or more', () => {
    expect(binPrice(0x80000, 10)).toBeUndefined();
    expect(binPrice(-0x80000, 10)).toBeUndefined();
  });

  it.each([
    [0.5, 10],
    [1, 0],
    [1, 65_536],
  ])('refuses bin %j step %j', (id, step) => {
    expect(() => binPrice(id, step)).toThrow(RangeError);
  });
});

describe('binPriceToPrice', () => {
  it('turns base units into whole tokens exactly', () => {
    // 1 lamport = 0.000000001 SOL, 1 micro-USDC = 0.000001: price 1 per base unit is 1000 USDC per SOL.
    const price = binPriceToPrice(ONE, 9, 6);
    expect(price.numerator * 1n).toBe(1000n * price.denominator);
  });
});
