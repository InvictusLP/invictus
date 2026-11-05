import { MAX_TICK, MIN_TICK } from '@invictus/protocols';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type DepthChange,
  EMPTY_TICK_DEPTH,
  foldTickDepth,
  MAX_DEPTH_BYTES,
  tickPointsSchema,
  undoTickDepth,
} from './ticks.ts';

const change = fc
  .tuple(fc.integer({ min: -300, max: 299 }), fc.integer({ min: 1, max: 100 }), fc.bigInt({ min: 1n, max: 10n ** 24n }))
  .map(
    ([tickLower, width, liquidityDelta]): DepthChange => ({ tickLower, tickUpper: tickLower + width, liquidityDelta }),
  );
// Mints, and burns of earlier mints only: a pool never holds negative liquidity.
const history = fc
  .array(change, { maxLength: 40 })
  .chain((mints) =>
    fc.subarray(mints).map((burns) => [...mints, ...burns.map((m) => ({ ...m, liquidityDelta: -m.liquidityDelta }))]),
  );

const pointsOf = (depth: ReturnType<typeof foldTickDepth>) => {
  if (depth.state !== 'exact') throw new Error('unavailable');
  return depth.points;
};
/** The liquidity at a tick straight from the definition: the sum of the changes whose range holds it. */
const liquidityAt = (changes: readonly DepthChange[], tick: number): bigint =>
  changes.reduce((sum, c) => (c.tickLower <= tick && tick < c.tickUpper ? sum + c.liquidityDelta : sum), 0n);

describe('foldTickDepth', () => {
  it('adds at the lower tick, subtracts at the upper and drops a tick that returns to zero', () => {
    const minted = foldTickDepth(EMPTY_TICK_DEPTH, [{ tickLower: -10, tickUpper: 20, liquidityDelta: 5n }]);
    expect(minted).toEqual({
      state: 'exact',
      points: [
        { tick: -10, net: '5' },
        { tick: 20, net: '-5' },
      ],
    });
    expect(undoTickDepth(minted, [{ tickLower: -10, tickUpper: 20, liquidityDelta: 5n }])).toEqual(EMPTY_TICK_DEPTH);
  });

  it('refuses a range that is empty, reversed or outside the tick range', () => {
    for (const [tickLower, tickUpper] of [
      [5, 5],
      [6, 5],
      [MIN_TICK - 1, 0],
      [0, MAX_TICK + 1],
    ] as const)
      expect(() => foldTickDepth(EMPTY_TICK_DEPTH, [{ tickLower, tickUpper, liquidityDelta: 1n }])).toThrow(RangeError);
  });

  it('is unavailable, not cut off, once the points outgrow the stored size', () => {
    const wide = Array.from({ length: Math.ceil(MAX_DEPTH_BYTES / 40) }, (_, i) => ({
      tickLower: 2 * i,
      tickUpper: 2 * i + 1,
      liquidityDelta: 10n ** 30n,
    }));
    const full = foldTickDepth(EMPTY_TICK_DEPTH, wide);
    expect(full).toEqual({ state: 'unavailable', reason: 'too-many-points' });
    expect(foldTickDepth(full, [{ tickLower: 0, tickUpper: 1, liquidityDelta: -1n }])).toBe(full);
  });

  it('accounts for jsonb overhead even when JSON text fits', () => {
    const points = Array.from({ length: 5_578 }, (_, tick) => ({ tick, net: '1' }));
    expect(JSON.stringify(points).length).toBeLessThan(MAX_DEPTH_BYTES);
    expect(tickPointsSchema.safeParse(points.slice(0, -1)).success).toBe(true);
    expect(tickPointsSchema.safeParse(points).success).toBe(false);
    const changes = Array.from({ length: 2_800 }, (_, i) => ({
      tickLower: 2 * i,
      tickUpper: 2 * i + 1,
      liquidityDelta: 1n,
    }));
    expect(foldTickDepth(EMPTY_TICK_DEPTH, changes)).toEqual({ state: 'unavailable', reason: 'too-many-points' });
  });

  it('rejects final net overflow in either direction but allows cancelling changes', () => {
    const max = (1n << 127n) - 1n;
    for (const liquidityDelta of [max, -max]) {
      const change = { tickLower: 0, tickUpper: 1, liquidityDelta };
      const depth = foldTickDepth(EMPTY_TICK_DEPTH, [change]);
      expect(tickPointsSchema.safeParse(pointsOf(depth)).success).toBe(true);
      const extra = { ...change, liquidityDelta: liquidityDelta > 0n ? 1n : -1n };
      expect(() => foldTickDepth(depth, [extra])).toThrow(RangeError);
      expect(foldTickDepth(depth, [extra, { ...extra, liquidityDelta: -extra.liquidityDelta }])).toEqual(depth);
    }
  });

  it('matches the definition: liquidity at a tick is the prefix sum of the nets', () => {
    fc.assert(
      fc.property(history, fc.integer({ min: -320, max: 420 }), (changes, tick) => {
        const points = pointsOf(foldTickDepth(EMPTY_TICK_DEPTH, changes));
        const fromPoints = points.reduce((sum, p) => (p.tick <= tick ? sum + BigInt(p.net) : sum), 0n);
        return fromPoints === liquidityAt(changes, tick);
      }),
      { numRuns: 1000 },
    );
  });

  it('gives the same points however the changes are batched or ordered', () => {
    fc.assert(
      fc.property(history, fc.nat(40), (changes, cut) => {
        const whole = foldTickDepth(EMPTY_TICK_DEPTH, changes);
        const split = foldTickDepth(foldTickDepth(EMPTY_TICK_DEPTH, changes.slice(0, cut)), changes.slice(cut));
        const reversed = foldTickDepth(EMPTY_TICK_DEPTH, [...changes].reverse());
        expect(split).toEqual(whole);
        expect(reversed).toEqual(whole);
      }),
      { numRuns: 500 },
    );
  });

  it('undoing the latest changes restores the prior distribution', () => {
    fc.assert(
      fc.property(history, fc.nat(40), (changes, cut) => {
        const prior = foldTickDepth(EMPTY_TICK_DEPTH, changes.slice(0, cut));
        const after = foldTickDepth(prior, changes.slice(cut));
        expect(undoTickDepth(after, changes.slice(cut))).toEqual(prior);
      }),
      { numRuns: 500 },
    );
  });

  it('produces points the strict schema accepts', () => {
    fc.assert(
      fc.property(history, (changes) => {
        tickPointsSchema.parse(pointsOf(foldTickDepth(EMPTY_TICK_DEPTH, changes)));
      }),
      { numRuns: 200 },
    );
    expect(
      tickPointsSchema.safeParse([
        { tick: 5, net: '1' },
        { tick: 5, net: '2' },
      ]).success,
    ).toBe(false);
    expect(tickPointsSchema.safeParse([{ tick: 5, net: '0' }]).success).toBe(false);
    expect(tickPointsSchema.safeParse([{ tick: 5, net: '1', extra: 1 }]).success).toBe(false);
  });
});
