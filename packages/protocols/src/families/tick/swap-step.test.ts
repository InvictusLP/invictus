import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { oracleSwapStep } from '../../../tests/oracle.ts';
import { tickToSqrtPrice } from './sqrt-price.ts';
import { computeSwapStep, nextSqrtPriceFromInput, nextSqrtPriceFromOutput } from './swap-step.ts';

const ONE = 10n ** 18n;
const Q96 = 1n << 96n;

describe('computeSwapStep', () => {
  it('stops at the target when the input is more than enough', () => {
    const target = 79623317895830914510639640423n; // sqrt(101/100) in Q96
    const step = computeSwapStep(Q96, target, 2n * ONE, ONE, 600);
    expect(step).toEqual({
      sqrtPrice: target,
      amountIn: 9975124224178055n,
      feeAmount: 5988667735148n,
      amountOut: 9925619580021728n,
    });
  });

  it('spends the whole input when the target is far', () => {
    const step = computeSwapStep(Q96, 79623317895830914510639640423n, 2n * ONE, 10n ** 15n, 600);
    expect(step.amountIn + step.feeAmount).toBe(10n ** 15n);
    expect(step.sqrtPrice).toBeGreaterThan(Q96);
  });

  it('pays no more than asked for an exact output', () => {
    const step = computeSwapStep(Q96, 79623317895830914510639640423n, 2n * ONE, -(10n ** 15n), 600);
    expect(step.amountOut).toBe(10n ** 15n);
  });

  it('crosses an empty range at no cost and rejects a fee above 100%', () => {
    const step = computeSwapStep(Q96, Q96 * 2n, 0n, ONE, 3000);
    expect(step).toEqual({ sqrtPrice: Q96 * 2n, amountIn: 0n, amountOut: 0n, feeAmount: 0n });
    expect(() => computeSwapStep(Q96, Q96 * 2n, ONE, ONE, 1_000_001)).toThrow(RangeError);
  });

  it('refuses an output the range cannot give', () => {
    expect(() => nextSqrtPriceFromOutput(Q96, 1n, 10n ** 30n, false)).toThrow(RangeError);
    expect(() => nextSqrtPriceFromInput(Q96, 0n, 1n, true)).toThrow(RangeError);
  });
});

describe('properties', () => {
  const tick = fc.integer({ min: -50_000, max: 50_000 });
  const liquidity = fc.bigInt({ min: 0n, max: 10n ** 26n });
  const amount = fc.bigInt({ min: 1n, max: 10n ** 24n });
  const fee = fc.constantFrom(0, 100, 500, 3000, 10_000, 999_999);

  it('equals the closed-form oracle for exact input and output, both directions', () => {
    fc.assert(
      fc.property(tick, tick, liquidity, amount, fc.boolean(), fee, (a, b, l, x, exactIn, f) => {
        fc.pre(a !== b);
        const current = tickToSqrtPrice(a);
        const target = tickToSqrtPrice(b);
        const remaining = exactIn ? x : -x;
        const got = computeSwapStep(current, target, l, remaining, f);
        expect(got).toEqual(oracleSwapStep(current, target, l, remaining, f));
      }),
      { numRuns: 3000 },
    );
  });

  it('never overspends the input and stays between the current price and the target', () => {
    fc.assert(
      fc.property(tick, tick, liquidity, amount, fee, (a, b, l, x, f) => {
        fc.pre(a !== b);
        const current = tickToSqrtPrice(a);
        const target = tickToSqrtPrice(b);
        const step = computeSwapStep(current, target, l, x, f);
        const [lo, hi] = current < target ? [current, target] : [target, current];
        return step.amountIn + step.feeAmount <= x && step.sqrtPrice >= lo && step.sqrtPrice <= hi;
      }),
    );
  });
});
