import { describe, expect, it } from 'vitest';
import { poolPriceUsd, type UsdModel } from './usd.ts';

const SQRT_ONE = String(2n ** 96n);
// Token0 has 18 decimals and token1 6: a sqrt price of 2^96 is 10^12 token1 per token0.
const model: UsdModel = { quoteToken: '2', quoteIsToken0: false, decimals0: 18, decimals1: 6 };
const price = (value: string, status: 'exact' | 'stale' = 'exact') => ({ status, value, observedAt: 100 }) as const;

describe('poolPriceUsd', () => {
  it('values the base token from the pool price and the quote token USD price, exactly', () => {
    expect(poolPriceUsd(model, { sqrtPrice: SQRT_ONE, quote: price('2') }, 2)).toEqual({
      status: 'exact',
      value: '2000000000000.00',
      observedAt: 100,
    });
  });

  it('divides when the quote token is token0', () => {
    expect(
      poolPriceUsd({ ...model, quoteIsToken0: true }, { sqrtPrice: SQRT_ONE, quote: price('3') }, 12),
    ).toMatchObject({ status: 'exact', value: '0.000000000003' });
  });

  it('is as stale as the quote price', () => {
    expect(poolPriceUsd(model, { sqrtPrice: SQRT_ONE, quote: price('2', 'stale') }, 0)).toMatchObject({
      status: 'stale',
    });
  });

  it('is unavailable with a reason, never zero, without a model, a pool price or a usable quote price', () => {
    const none = { sqrtPrice: undefined, quote: price('2') };
    for (const answer of [
      poolPriceUsd(undefined, none, 2),
      poolPriceUsd(model, none, 2),
      poolPriceUsd(model, { sqrtPrice: SQRT_ONE, quote: undefined }, 2),
      poolPriceUsd(model, { sqrtPrice: '0', quote: price('2') }, 2),
      poolPriceUsd(model, { sqrtPrice: '1.5', quote: price('2') }, 2),
      poolPriceUsd(model, { sqrtPrice: '', quote: price('2') }, 2),
      poolPriceUsd(model, { sqrtPrice: SQRT_ONE, quote: { status: 'unavailable', reason: 'no route' } }, 2),
    ])
      expect(answer).toEqual({ status: 'unavailable', reason: expect.any(String) });
  });
});
