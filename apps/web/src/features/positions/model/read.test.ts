import { positionListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { amountsOf, hasFees, isFullRange, priceOf, rangeOf, unclaimedOf, unclaimedUsdOf } from './read';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const ranged = positions.find((position) => position.rangeLow !== null);
if (!ranged) throw new Error('the mock has no ranged position');
const missing = { status: 'unavailable', reason: 'Not read yet.' } as const;

describe('reading an open position', () => {
  it('writes base units as tokens at each token decimals', () => {
    const position = {
      ...ranged,
      pool: {
        ...ranged.pool,
        base: { ...ranged.pool.base, decimals: 6 },
        quote: { ...ranged.pool.quote, decimals: 18 },
      },
      amounts: { base: '1500000', quote: '2000000000000000000' },
    };
    expect(amountsOf(position)).toEqual({ base: '1.500000', quote: '2.000000000000000000' });
  });

  it('reads the price and the range when they are known', () => {
    expect(priceOf(ranged)).toBeGreaterThan(0);
    const range = rangeOf(ranged);
    expect(range && range.low < range.high).toBe(true);
    expect(isFullRange(ranged)).toBe(false);
  });

  it('has no price or range while they are not known, and never makes one up', () => {
    const position = { ...ranged, price: missing, rangeLow: missing };
    expect(priceOf(position)).toBeNull();
    expect(rangeOf(position)).toBeNull();
    // An unknown edge is not a full range: a full range has no edges at all.
    expect(isFullRange(position)).toBe(false);
  });

  it('tells a full range by its missing edges', () => {
    expect(isFullRange({ ...ranged, rangeLow: null, rangeHigh: null })).toBe(true);
  });

  it('has no fees to claim while they are not read, so a claim is never offered on a guess', () => {
    const position = { ...ranged, unclaimed: missing, unclaimedUsd: missing };
    expect([unclaimedOf(position), unclaimedUsdOf(position), hasFees(position)]).toEqual([null, null, false]);
  });
});
