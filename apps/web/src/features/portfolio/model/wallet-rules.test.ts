import { describe, expect, it } from 'vitest';
import { worthOf } from './wallet-rules';

const asOf = 1_792_108_800;

describe('worthOf', () => {
  it('keeps an exact total at asOf when every holding is exact', () => {
    expect(
      worthOf(
        [
          { valueUsd: { status: 'exact', value: '9007199254740993.01', observedAt: asOf - 20 } },
          { valueUsd: { status: 'exact', value: '0.002', observedAt: asOf - 10 } },
        ],
        asOf,
      ),
    ).toEqual({ status: 'exact', value: '9007199254740993.012', observedAt: asOf });
  });

  it('preserves a stale holding and its source observation time', () => {
    expect(worthOf([{ valueUsd: { status: 'stale', value: '12.50', observedAt: asOf - 60 } }], asOf)).toEqual({
      status: 'stale',
      value: '12.50',
      observedAt: asOf - 60,
    });
  });

  it('uses the oldest included observation for a stale total regardless of order', () => {
    const holdings = [
      { valueUsd: { status: 'stale', value: '1.25', observedAt: asOf - 30 } },
      { valueUsd: { status: 'exact', value: '2.005', observedAt: asOf - 90 } },
      { valueUsd: { status: 'stale', value: '3', observedAt: asOf - 60 } },
    ] as const;
    for (const ordered of [holdings, [...holdings].reverse()]) {
      expect(worthOf(ordered, asOf)).toEqual({ status: 'stale', value: '6.255', observedAt: asOf - 90 });
    }
  });

  it('returns unavailable if any holding is unpriced, even alongside stale values', () => {
    const holdings = [
      { valueUsd: { status: 'stale', value: '12.50', observedAt: asOf - 60 } },
      { valueUsd: { status: 'unavailable', reason: 'No price' } },
    ] as const;
    for (const ordered of [holdings, [...holdings].reverse()]) {
      expect(worthOf(ordered, asOf)).toEqual({
        status: 'unavailable',
        reason: 'A token of these wallets has no price.',
      });
    }
  });

  it('keeps an empty wallet exact at asOf', () => {
    expect(worthOf([], asOf)).toEqual({ status: 'exact', value: '0', observedAt: asOf });
  });
});
