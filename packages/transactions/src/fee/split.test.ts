import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { feeOf } from './split.ts';

const amount = fc.bigInt({ min: 0n, max: 2n ** 256n - 1n });
const rate = fc.bigInt({ min: 0n, max: 1_000_000_000n });

/** The oracle: the largest fee whose share of the amount does not exceed the rate, found by search from a bound. */
function naive(a: bigint, r: bigint): bigint {
  let fee = (a * r) / 1_000_000_000n + 2n;
  while (fee * 1_000_000_000n > a * r) fee -= 1n;
  return fee;
}

describe('feeOf', () => {
  it('splits exactly: fee plus net is the amount, and the fee never exceeds the rate', () => {
    fc.assert(
      fc.property(amount, rate, (a, r) => {
        const { fee, net } = feeOf(a, r);
        expect(fee + net).toBe(a);
        expect(fee).toBeGreaterThanOrEqual(0n);
        expect(net).toBeGreaterThanOrEqual(0n);
        expect(fee * 1_000_000_000n).toBeLessThanOrEqual(a * r);
      }),
    );
  });

  it('matches a naive search for the largest fee within the rate', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 30n }), rate, (a, r) => {
        expect(feeOf(a, r).fee).toBe(naive(a, r));
      }),
    );
  });

  it('charges nothing at rate 0 and everything at rate one', () => {
    fc.assert(
      fc.property(amount, (a) => {
        expect(feeOf(a, 0n)).toEqual({ fee: 0n, net: a });
        expect(feeOf(a, 1_000_000_000n)).toEqual({ fee: a, net: 0n });
      }),
    );
  });

  it('rounds down: a fee under one base unit is nothing', () => {
    expect(feeOf(999n, 1_000_000n)).toEqual({ fee: 0n, net: 999n });
    expect(feeOf(1_000n, 1_000_000n)).toEqual({ fee: 1n, net: 999n });
  });

  it('is monotone in the amount', () => {
    fc.assert(
      fc.property(amount, amount, rate, (x, y, r) => {
        const [low, high] = x < y ? [x, y] : [y, x];
        expect(feeOf(low, r).fee).toBeLessThanOrEqual(feeOf(high, r).fee);
      }),
    );
  });

  it('refuses a negative amount and a rate out of range', () => {
    expect(() => feeOf(-1n, 0n)).toThrow(RangeError);
    expect(() => feeOf(1n, -1n)).toThrow(RangeError);
    expect(() => feeOf(1n, 1_000_000_001n)).toThrow(RangeError);
  });
});
