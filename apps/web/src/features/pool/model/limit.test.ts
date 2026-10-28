import { describe, expect, it } from 'vitest';
import { formatRatio } from '@/internal/core';
import type { AnyMeasured } from '@/lib/measured';
import { limitAmounts } from './limit';

const exact = (value: string): AnyMeasured<string> => ({ status: 'exact', value, observedAt: 1 });
const prices = { priceUsd: exact('3'), marketCap: exact('9'), quoteUsd: exact('1') };
const order = { ...prices, side: 'buy', target: 'price', amount: '9007199254740993.01', at: '2' } as const;
const nonExact: AnyMeasured<string>[] = [
  { status: 'stale', value: '1', observedAt: 1 },
  { status: 'provisional', value: '1', observedAt: 1, source: 'single-feed' },
  {
    status: 'disputed',
    values: [
      { value: '1', source: 'a' },
      { value: '2', source: 'b' },
    ],
    observedAt: 1,
  },
  { status: 'unavailable', reason: 'No feed' },
  { status: 'unknown' },
];

describe('limit amounts', () => {
  it('keeps amount digits beyond binary float precision', () => {
    const result = limitAmounts(order);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(formatRatio(result.receives, 3, 'toward-zero')).toBe('4503599627370496.505');
    expect(formatRatio(result.valueUsd, 2, 'toward-zero')).toBe(order.amount);
  });

  it('does not round a market-cap fill price before calculating the sell proceeds', () => {
    const result = limitAmounts({
      ...order,
      target: 'market-cap',
      side: 'sell',
      amount: '3',
      at: '1',
      priceUsd: exact('0.000000000000000001'),
      marketCap: exact('3'),
    });
    expect(result?.fillPrice).toMatchObject({ numerator: 1n, denominator: 3000000000000000000n });
    expect(result?.receives).toMatchObject({ numerator: 1n, denominator: 1000000000000000000n });
    expect(result?.valueUsd).toEqual(result?.receives);
  });

  it.each(nonExact)('blocks every required measurement when it is $status', (measurement) => {
    for (const key of ['priceUsd', 'marketCap', 'quoteUsd'] as const) {
      expect(limitAmounts({ ...order, target: 'market-cap', [key]: measurement })).toBeNull();
    }
    expect(limitAmounts({ ...order, priceUsd: measurement })).toBeNull();
    expect(limitAmounts({ ...order, quoteUsd: measurement })).toBeNull();
    // A price target does not need a market-cap measurement.
    expect(limitAmounts({ ...order, marketCap: measurement })).not.toBeNull();
  });

  it('accepts the legacy exact state and rejects invalid inputs and zero denominators', () => {
    expect(limitAmounts({ ...order, quoteUsd: { status: 'ok', value: '1', observedAt: 1 } })).not.toBeNull();
    for (const value of ['0', '-1', 'NaN', 'Infinity', '1e3', '1'.repeat(1025)]) {
      for (const key of ['amount', 'at'] as const) expect(limitAmounts({ ...order, [key]: value })).toBeNull();
      for (const key of ['priceUsd', 'marketCap', 'quoteUsd'] as const)
        expect(limitAmounts({ ...order, target: 'market-cap', [key]: exact(value) })).toBeNull();
    }
  });
});
