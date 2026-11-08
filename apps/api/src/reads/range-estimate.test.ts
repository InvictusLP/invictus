import { formatRatio } from '@invictus/core';
import { tickToPrice, tickToSqrtPrice } from '@invictus/protocols';
import { describe, expect, it } from 'vitest';
import { BadRange, NoReplay, type RangeRow, rangeEstimate, rangeTicks, type SwapRow } from './range-estimate.ts';

const DAY = 86_400;
const row: RangeRow = {
  family: 'tick',
  tick_spacing: 60,
  decimals0: 18,
  decimals1: 18,
  base_is_token0: true,
  fee_ppb: '3000000',
};
const query = { low: '0.9', high: '1.1', lookbackDays: 1 };
const start = { tick: 0, sqrt_price: tickToSqrtPrice(0).toString() };
const settings = { swapDays: 30, maxSwaps: 1000 };
const window = { from: 1_000_000, to: 1_000_000 + DAY };
const swap = (over: Partial<SwapRow> = {}): SwapRow => ({
  time: String(window.from + 100),
  amount0: '1000000000000000',
  amount1: '-990000000000000',
  tick: 0,
  sqrt_price: tickToSqrtPrice(0).toString(),
  liquidity: (10n ** 20n).toString(),
  fee_ppb: null,
  ...over,
});
const estimate = (swaps: SwapRow[] = [swap()], over: Partial<typeof query> = {}, r: RangeRow = row) =>
  rangeEstimate(r, start, swaps, { ...query, ...over }, window, settings);

describe('rangeTicks', () => {
  it('widens the asked prices to the pool’s spacing, both ways round', () => {
    const { tickLower, tickUpper } = rangeTicks(row, query);
    expect(tickLower % 60 === 0).toBe(true);
    expect(tickUpper % 60 === 0).toBe(true);
    expect(tickLower).toBeLessThanOrEqual(-1054);
    expect(tickUpper).toBeGreaterThanOrEqual(953);
    // A pool priced the other way round has the range reversed in ticks.
    const flipped = rangeTicks({ ...row, base_is_token0: false }, query);
    expect(flipped.tickLower).toBeLessThanOrEqual(-953);
    expect(flipped.tickUpper).toBeGreaterThanOrEqual(1054);
    expect(formatRatio(tickToPrice(tickLower, 18, 18), 2, 'toward-zero')).toBe('0.89');
  });

  it('refuses a range that is empty, reversed, not positive or outside the pool’s prices', () => {
    for (const bad of [
      { low: '1', high: '1' },
      { low: '2', high: '1' },
      { low: '0', high: '1' },
      { low: '1', high: '1'.padEnd(41, '0') },
    ])
      expect(() => rangeTicks(row, { ...query, ...bad })).toThrow(BadRange);
    expect(() => rangeTicks({ ...row, tick_spacing: null }, query)).toThrow(NoReplay);
  });
});

describe('rangeEstimate', () => {
  it('is an estimate, exact figures from the replayed swaps', () => {
    const answer = estimate();
    expect(answer).toMatchObject({ label: 'estimate from past data', lookbackDays: 1, asOf: window.to });
    expect(answer.inRangePercent).toEqual({ status: 'exact', value: '100.0000', observedAt: window.to });
    expect(answer.feeAprPercent.status).toBe('exact');
    expect(answer.versusHoldPercent).toMatchObject({ status: 'exact', value: '0.0000' });
  });

  it('says why a figure is unavailable and never interpolates', () => {
    const reason = (answer: ReturnType<typeof estimate>) =>
      answer.feeAprPercent.status === 'unavailable' ? answer.feeAprPercent.reason : 'available';
    expect(reason(estimate([swap({ liquidity: null })]))).toMatch(/no stored tick, price or liquidity/);
    expect(reason(estimate([swap()], { lookbackDays: 31 }))).toBe('swaps are kept for 30 days');
    expect(reason(estimate([swap()], {}, { ...row, fee_ppb: null }))).toBe('the pool has no stored fee');
    expect(reason(rangeEstimate(row, null, [], query, window, settings))).toMatch(/before the window/);
    expect(reason(rangeEstimate(row, start, [swap(), swap()], query, window, { ...settings, maxSwaps: 1 }))).toMatch(
      /more swaps/,
    );
  });

  it('refuses a pool with no tick grid', () => {
    expect(() => estimate([], {}, { ...row, family: 'reserve' })).toThrow(NoReplay);
  });
});
