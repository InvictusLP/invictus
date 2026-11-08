import { addRatios, compareRatios, createRatio, parseRatio, type Ratio } from '@invictus/core';
import { tickToSqrtPrice } from '@invictus/protocols';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type RangeReplayInput, type ReplaySwap, replayRange } from './replay.ts';

const DAY = 86_400;
const Q96 = 1n << 96n;
const input = (swaps: readonly ReplaySwap[], over: Partial<RangeReplayInput> = {}): RangeReplayInput => ({
  start: { sqrtPrice: Q96, tick: 0 },
  from: 0,
  to: DAY,
  swaps,
  tickLower: -600,
  tickUpper: 600,
  notional: 1_000_000_000_000n,
  poolFeePpb: 3_000_000n,
  ...over,
});
const swap = (time: number, over: Partial<ReplaySwap> = {}): ReplaySwap => ({
  time,
  amount0: 1_000_000n,
  amount1: -990_000n,
  tick: 0,
  sqrtPrice: Q96,
  liquidity: 10n ** 15n,
  feePpb: null,
  ...over,
});
const between = (value: Ratio, low: string, high: string) =>
  compareRatios(value, parseRatio(low)) >= 0 && compareRatios(value, parseRatio(high)) <= 0;

describe('replayRange', () => {
  it('is in range all window with no swaps and earns nothing, against holding the same deposit', () => {
    const answer = replayRange(input([]));
    if (answer.state !== 'exact') throw new Error(answer.state);
    expect(answer.inRangePercent).toEqual(createRatio(100n, 1n));
    expect(answer.feeAprPercent).toEqual(createRatio(0n, 1n));
    expect(answer.versusHoldPercent).toEqual(createRatio(0n, 1n));
  });

  it('shares a swap’s fee with the liquidity stored beside it', () => {
    // A position of the same size as the swap's liquidity takes half of a 0.3% fee on 1,000,000: 1,500 on a notional
    // of 1e12 is 1.5e-7 of it, annualised over one day (365 days) and written as percent.
    const l = 10n ** 15n;
    const answer = replayRange(input([swap(10, { liquidity: l })], { notional: 2_000_000_000_000n }));
    if (answer.state !== 'exact') throw new Error(answer.state);
    expect(answer.feeAprPercent.numerator).toBeGreaterThan(0n);
    expect(between(answer.feeAprPercent, '0', '0.01')).toBe(true);
  });

  it('counts only the time the tick sat inside the range', () => {
    const answer = replayRange(
      input([swap(DAY / 4, { tick: 5_000, sqrtPrice: tickToSqrtPrice(5_000) }), swap(DAY / 2, { tick: 0 })]),
    );
    if (answer.state !== 'exact') throw new Error(answer.state);
    // In range for the first quarter, out for the second, in again for the second half.
    expect(answer.inRangePercent).toEqual(createRatio(75n, 1n));
  });

  it('is unavailable, with the reason, rather than interpolating a missing figure', () => {
    expect(replayRange(input([swap(5, { liquidity: null })]))).toEqual({
      state: 'unavailable',
      reason: 'a swap in the window has no stored tick, price or liquidity',
    });
    expect(replayRange(input([swap(5)], { poolFeePpb: null }))).toMatchObject({
      state: 'unavailable',
      reason: 'the pool has no stored fee',
    });
    expect(replayRange(input([swap(5, { tick: null })]))).toMatchObject({ state: 'unavailable' });
  });

  it('uses a swap’s own fee over the pool’s', () => {
    const own = replayRange(input([swap(5, { feePpb: 10_000_000n })]));
    const pool = replayRange(input([swap(5)]));
    if (own.state !== 'exact' || pool.state !== 'exact') throw new Error('unavailable');
    expect(compareRatios(own.feeAprPercent, pool.feeAprPercent)).toBe(1);
  });

  it('refuses a malformed window, range or order', () => {
    expect(() => replayRange(input([], { from: 5, to: 5 }))).toThrow(RangeError);
    expect(() => replayRange(input([], { tickLower: 10, tickUpper: 10 }))).toThrow(RangeError);
    expect(() => replayRange(input([], { notional: 0n }))).toThrow(RangeError);
    expect(() => replayRange(input([swap(9), swap(3)]))).toThrow('ascend');
  });

  // A deliberately naive replay: the swaps in range are picked with a filter, the time in range is summed from the
  // intervals between state changes, and the fees are summed with a reduce, in exact rationals where it can be.
  it('equals a naive per-swap loop on any run of swaps', () => {
    const swaps = fc
      .array(
        fc.record({
          dt: fc.integer({ min: 0, max: 3_000 }),
          tick: fc.integer({ min: -1_500, max: 1_500 }),
          amount0: fc.bigInt({ min: 0n, max: 10n ** 12n }),
          amount1: fc.bigInt({ min: 0n, max: 10n ** 12n }),
          liquidity: fc.bigInt({ min: 1n, max: 10n ** 16n }),
          fee: fc.option(fc.bigInt({ min: 0n, max: 100_000_000n }), { nil: null }),
        }),
        { maxLength: 40 },
      )
      .map((rows) => {
        let time = 0;
        return rows.map((row): ReplaySwap => {
          time += row.dt;
          return {
            time,
            amount0: row.amount0,
            amount1: -row.amount1,
            tick: row.tick,
            sqrtPrice: tickToSqrtPrice(row.tick),
            liquidity: row.liquidity,
            feePpb: row.fee,
          };
        });
      });
    fc.assert(
      fc.property(swaps, (list) => {
        fc.pre(list.every((s) => s.time < DAY));
        const answer = replayRange(input(list));
        if (answer.state !== 'exact') throw new Error('unavailable');
        const states = [{ time: 0, tick: 0 }, ...list.map((s) => ({ time: s.time, tick: s.tick as number }))];
        const seconds = states
          .map((s, i) => ({ s, until: states[i + 1]?.time ?? DAY }))
          .filter(({ s }) => s.tick >= -600 && s.tick < 600)
          .reduce((sum, { s, until }) => sum + (until - s.time), 0);
        expect(answer.inRangePercent).toEqual(createRatio(BigInt(seconds) * 100n, BigInt(DAY)));
      }),
      { numRuns: 200 },
    );
  });

  it('earns what each swap would earn alone, when the price does not move', () => {
    const run = fc.array(
      fc.record({
        tick: fc.integer({ min: -1_500, max: 1_500 }),
        amount0: fc.bigInt({ min: 0n, max: 10n ** 12n }),
        amount1: fc.bigInt({ min: 0n, max: 10n ** 12n }),
        liquidity: fc.bigInt({ min: 1n, max: 10n ** 16n }),
      }),
      { maxLength: 25 },
    );
    fc.assert(
      fc.property(run, (rows) => {
        const swaps = rows.map((row, i) =>
          swap(i + 1, { ...row, amount1: row.amount1, sqrtPrice: Q96, feePpb: 3_000_000n }),
        );
        const whole = replayRange(input(swaps));
        const parts = swaps.map((single) => replayRange(input([single])));
        if (whole.state !== 'exact' || parts.some((part) => part.state !== 'exact')) throw new Error('unavailable');
        const sum = parts.reduce<Ratio>(
          (total, part) => (part.state === 'exact' ? addRatios(total, part.feeAprPercent) : total),
          createRatio(0n, 1n),
        );
        expect(whole.feeAprPercent).toEqual(sum);
      }),
      { numRuns: 200 },
    );
  });
});
