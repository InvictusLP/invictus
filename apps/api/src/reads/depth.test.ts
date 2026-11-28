import { describe, expect, it } from 'vitest';
import { type DepthRow, depthAnswer, NoDepth } from './depth.ts';

const NOW = 1_000_000;
const reserve: DepthRow = {
  family: 'reserve',
  curve: null,
  protocol: 'uniswap',
  variant: 'v2',
  bin_step: null,
  active_bin_id: null,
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

describe('depth of a Meteora DLMM pool', () => {
  const dlmm: DepthRow = {
    ...reserve,
    family: 'bin',
    protocol: 'meteora',
    variant: 'dlmm',
    decimals0: 6,
    decimals1: 6,
    reserve0: null,
    reserve1: null,
    bin_step: 10,
    active_bin_id: 0,
    depth_state: 'exact',
    grid: 'bins',
    points: [
      { bin: -1, x: '0', y: '500' },
      { bin: 0, x: '300', y: '200' },
      { bin: 2, x: '700', y: '0' },
    ],
  };
  const window = { binTicks: 1, binsEachSide: 3, places: 8, staleAfterSeconds: 60 };

  it("lists the bins around the active one at the program's price, the unlisted ones holding nothing", () => {
    const answer = depthAnswer(dlmm, NOW, window);
    expect(answer.grid).toBe('bins');
    expect(answer.price).toBe('1.00000000');
    expect(answer.bins).toHaveLength(7);
    expect(answer.active).toBe(3);
    expect(answer.bins.map((bin) => [bin.base, bin.quote])).toEqual([
      ['0', '0'],
      ['0', '0'],
      ['0', '500'],
      ['300', '200'],
      ['0', '0'],
      ['700', '0'],
      ['0', '0'],
    ]);
    // Each bin ends where the next begins, and the bin of the active id starts at the pool price.
    for (const [i, bin] of answer.bins.slice(1).entries()) expect(bin.low).toBe(answer.bins[i]?.high);
    expect(answer.bins[3]?.low).toBe('1.00000000');
    expect(Number(answer.bins[3]?.high)).toBeCloseTo(1.001, 6);
  });

  it('turns the bins round when the pool price base is token1', () => {
    const answer = depthAnswer({ ...dlmm, base_is_token0: false }, NOW, window);
    expect(answer.active).toBe(3);
    expect(answer.bins[3]).toMatchObject({ base: '200', quote: '300' });
    expect(Number(answer.bins[0]?.low)).toBeLessThan(Number(answer.bins[6]?.low));
  });

  it('serves no other bin pool, and none whose distribution is missing, unavailable or unreadable', () => {
    expect(() => depthAnswer({ ...dlmm, protocol: 'pancake', variant: 'infinity-bin' }, NOW, window)).toThrow(NoDepth);
    expect(() => depthAnswer({ ...dlmm, depth_state: null }, NOW, window)).toThrow('not stored');
    expect(() =>
      depthAnswer({ ...dlmm, depth_state: 'unavailable', depth_reason: 'too-many-arrays' }, NOW, window),
    ).toThrow('too-many-arrays');
    expect(() => depthAnswer({ ...dlmm, points: [{ bin: 1, x: '-1', y: '0' }] }, NOW, window)).toThrow('not readable');
    expect(() => depthAnswer({ ...dlmm, active_bin_id: 524_286 }, NOW, window)).toThrow('outside the range');
  });
});
