import { createRatio, formatRatio } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { networkFeeUsd } from './network-fee.ts';

const base = { gasUnits: 140_731n, feePerGas: 2_000_000_000n, feeObservedAt: 1000, nativeDecimals: 18 };
const price = (usd: bigint, observedAt = 1200) => ({
  status: 'exact' as const,
  value: createRatio(usd, 1n),
  observedAt,
});

describe('networkFeeUsd', () => {
  it.each([
    [-1n, 1n],
    [1n, -1n],
    [-1n, -1n],
    [-1n, 0n],
    [0n, -1n],
  ])('rejects negative inputs: gasUnits=%s, feePerGas=%s', (gasUnits, feePerGas) => {
    expect(() => networkFeeUsd({ ...base, gasUnits, feePerGas, nativePrice: price(3000n) })).toThrow(RangeError);
  });

  it('preserves amount decimal validation for non-negative inputs', () => {
    expect(() => networkFeeUsd({ ...base, nativeDecimals: -1, nativePrice: price(3000n) })).toThrow(RangeError);
  });

  it('multiplies gas by the fee per gas and values it at the native price, exactly', () => {
    const fee = networkFeeUsd({ ...base, nativePrice: price(3000n) });
    // 140731 x 2 gwei = 281,462 gwei = 0.000281462 native; at 3000 USD that is 0.844386
    expect(fee).toMatchObject({ status: 'exact', observedAt: 1000 });
    if (fee.status === 'exact') expect(formatRatio(fee.value, 6, 'floor')).toBe('0.844386');
  });

  it('is unavailable, never a figure, when the native price is', () => {
    const missing = networkFeeUsd({ ...base, nativePrice: { status: 'unavailable', reason: 'no price' } });
    expect(missing).toEqual({ status: 'unavailable', reason: 'no price' });
  });

  it('is unavailable when the native price is stale', () => {
    const fee = networkFeeUsd({ ...base, nativePrice: { ...price(3000n), status: 'stale' } });
    expect(fee).toEqual({ status: 'unavailable', reason: 'a token price is stale' });
  });

  it.each([{ gasUnits: 0n }, { feePerGas: 0n }])('is a measured zero for zero input %s', (zeroInput) => {
    const fee = networkFeeUsd({ ...base, ...zeroInput, nativePrice: price(3000n) });
    expect(fee.status).toBe('exact');
    if (fee.status === 'exact') expect(formatRatio(fee.value, 2, 'floor')).toBe('0.00');
  });
});
