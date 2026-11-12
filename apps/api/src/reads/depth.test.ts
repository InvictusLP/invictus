import { describe, expect, it } from 'vitest';
import { type DepthRow, depthAnswer, NoDepth } from './depth.ts';

const settings = { binTicks: 10, binsEachSide: 2, places: 6, staleAfterSeconds: 60 };
const row = (over: Partial<DepthRow> = {}): DepthRow => ({
  family: 'bin',
  decimals0: 9,
  decimals1: 9,
  base_is_token0: true,
  sqrt_price: null,
  tick: null,
  active_bin_id: 0,
  bin_step: 100,
  state_at: '1000',
  depth_state: 'exact',
  depth_reason: null,
  grid: 'bins',
  points: [
    { bin: -3, x: '5', y: '5' },
    { bin: -1, x: '0', y: '7' },
    { bin: 0, x: '4', y: '3' },
    { bin: 2, x: '9', y: '0' },
  ],
  quote_price: null,
  quote_price_state: 'unavailable',
  quote_price_reason: 'no price',
  quote_price_at: null,
  ...over,
});

describe('depthAnswer for a bin pool', () => {
  it('lists the stored bins within the window from the lowest price up, priced by the bin step', () => {
    const depth = depthAnswer(row(), 1000, settings);
    expect(depth.grid).toBe('bins');
    expect(depth.price).toBe('1.000000');
    expect(depth.bins.map((b) => b.base)).toEqual(['0', '4', '9']);
    expect(depth.bins[0]).toMatchObject({ low: '0.990099', high: '1.000000', quote: '7' });
    expect(depth.bins[2]).toMatchObject({ low: '1.020100', high: '1.030301' });
    expect(depth.active).toBe(1);
    expect(depth.bins[0]?.valueUsd.status).toBe('unavailable');
  });

  it('puts the highest base price first when the base is token1, with the active entry following', () => {
    const depth = depthAnswer(row({ base_is_token0: false }), 1000, settings);
    expect(depth.bins.map((b) => b.base)).toEqual(['0', '3', '7']);
    expect(depth.active).toBe(1);
  });

  it('has no active entry when the active bin holds nothing', () => {
    const depth = depthAnswer(row({ active_bin_id: 1 }), 1000, settings);
    expect(depth.active).toBeNull();
  });

  it('refuses a pool without its step, an unavailable or unreadable distribution', () => {
    expect(() => depthAnswer(row({ bin_step: null }), 1000, settings)).toThrow(NoDepth);
    expect(() => depthAnswer(row({ depth_state: 'unavailable', depth_reason: 'x' }), 1000, settings)).toThrow('x');
    expect(() => depthAnswer(row({ points: [{ bin: 1 }] }), 1000, settings)).toThrow(NoDepth);
  });
});
