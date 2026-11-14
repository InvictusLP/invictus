import { describe, expect, it } from 'vitest';
import { type DepthRow, depthAnswer, NoDepth } from './depth.ts';

const NOW = 1_000_000;
const reserve: DepthRow = {
  family: 'reserve',
  curve: null,
  decimals0: 18,
  decimals1: 6,
  base_is_token0: true,
  sqrt_price: null,
  tick: null,
  reserve0: (5n * 10n ** 21n).toString(),
  reserve1: (10n ** 10n).toString(),
  state_at: String(NOW - 3),
  depth_state: null,
  depth_reason: null,
  grid: null,
  points: null,
  quote_price: '1',
  quote_price_state: 'exact',
  quote_price_reason: null,
  quote_price_at: String(NOW - 1),
};
// Bins wide enough that twenty either side cover the whole tick range.
const whole = { binTicks: 100_000, binsEachSide: 20, places: 8, staleAfterSeconds: 60 };

describe('depth of a constant-product pool', () => {
  it('holds the reserves across the whole range, token1 below the price and token0 above it', () => {
    const answer = depthAnswer(reserve, NOW, whole);
    const sum = (key: 'base' | 'quote') => answer.bins.reduce((total, bin) => total + BigInt(bin[key]), 0n);
    // The Q96 root of the price and of each tick edge are rounded, so the bins are short of the reserve by less than
    // a trillionth of it.
    expect(5n * 10n ** 21n - sum('base')).toBeLessThan(5n * 10n ** 9n);
    expect(10n ** 10n - sum('quote')).toBeLessThan(100n);
    const at = answer.active ?? -1;
    expect(at).toBeGreaterThanOrEqual(0);
    const active = answer.bins[at];
    expect(BigInt(active?.base ?? 0)).toBeGreaterThan(0n);
    expect(BigInt(active?.quote ?? 0)).toBeGreaterThan(0n);
    expect(answer.bins.slice(0, at).every((bin) => bin.base === '0')).toBe(true);
    expect(answer.bins.slice(at + 1).every((bin) => bin.quote === '0')).toBe(true);
  });

  it('prices token0 in token1 at the reserves, and the other way round when token1 is the base', () => {
    // 1e10 units of 6 decimals (10 000) for 5 000 tokens of 18 decimals: 2 per token0.
    expect(depthAnswer(reserve, NOW, whole).price).toBe('2.00000000');
    expect(depthAnswer({ ...reserve, base_is_token0: false }, NOW, whole).price).toBe('0.50000000');
  });

  it('has no depth for a pool on the stable curve, which is not constant product', () => {
    expect(() => depthAnswer({ ...reserve, curve: 'stable' }, NOW, whole)).toThrow('stable-curve pool');
  });

  it('has no depth without reserves, with an empty pool, or at a price outside the tick range', () => {
    expect(() => depthAnswer({ ...reserve, reserve0: null }, NOW, whole)).toThrow(NoDepth);
    expect(() => depthAnswer({ ...reserve, reserve1: '0' }, NOW, whole)).toThrow('no reserve');
    expect(() => depthAnswer({ ...reserve, reserve0: '1', reserve1: (10n ** 60n).toString() }, NOW, whole)).toThrow(
      'outside the range',
    );
  });
});
