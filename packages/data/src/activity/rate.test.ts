import { createRatio } from '@invictus/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { waitBound } from './bounds.ts';
import { GROUP_MODES, POOL_FAMILIES } from './groups.ts';
import { type ActivityRules, classOf, isTrending, movedBy, onImpact, onSwap, quiet, rates } from './rate.ts';

const rules: ActivityRules = {
  tauFastS: 60,
  tauSlowS: 900,
  busyPerMin: 10,
  activePerMin: 1,
  priceMove: createRatio(5n, 1000n),
  liquidityMove: createRatio(1n, 10n),
  busyForMs: 120_000,
  trendingFactor: 5,
};

describe('activity rate', () => {
  it('refuses a negative input to movedBy', () => {
    const r = (n: bigint) => createRatio(n, 1n);
    expect(() => movedBy(r(-100n), r(-100n), createRatio(1n, 100n))).toThrow(RangeError);
    expect(() => movedBy(r(100n), r(-1n), createRatio(1n, 100n))).toThrow(RangeError);
    expect(() => movedBy(r(100n), r(100n), createRatio(-1n, 100n))).toThrow(RangeError);
  });

  it('equals its closed form, the sum of decayed 1/τ per swap', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 3_600_000 }), { minLength: 1, maxLength: 60 }),
        fc.nat(3_600_000),
        (gaps, tail) => {
          let a = quiet(0);
          const times: number[] = [];
          let t = 0;
          for (const g of gaps) {
            t += g;
            times.push(t);
            a = onSwap(a, t, false, rules);
          }
          const now = t + tail;
          const closed = (tau: number) => times.reduce((sum, s) => sum + Math.exp(-(now - s) / 1000 / tau) / tau, 0);
          const got = rates(a, now, rules);
          expect(got.fast).toBeCloseTo(closed(60), 9);
          expect(got.slow).toBeCloseTo(closed(900), 9);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('classes by the larger rate against the thresholds, and fades back to slow', () => {
    let a = quiet(0);
    for (let i = 0; i < 12; i++) a = onSwap(a, i * 1000, false, rules); // 12 swaps in 12 s
    expect(classOf(a, 12_000, rules)).toBe('busy');
    expect(isTrending(a, 12_000, rules)).toBe(true);
    expect(classOf(a, 3_600_000, rules)).toBe('slow');
    expect(classOf(quiet(0), 0, rules)).toBe('slow');
    expect(classOf(quiet(-1), -1, rules)).toBe('slow');
    let b = quiet(0);
    for (let i = 0; i < 3; i++) b = onSwap(b, i * 1000, false, rules);
    expect(classOf(b, 3_000, rules)).toBe('active');
  });

  it('is busy for the impact window after a big move, then returns to its rate', () => {
    const a = onSwap(quiet(0), 1000, true, rules);
    expect(classOf(a, 1000 + 119_999, rules)).toBe('busy');
    expect(classOf(a, 1000 + 120_000, rules)).toBe('slow');
    expect(classOf(onImpact(quiet(0), 5000, rules), 6000, rules)).toBe('busy');
    expect(() => onSwap(a, 999, false, rules)).toThrow(RangeError);
    expect(() => onImpact(a, 999, rules)).toThrow(RangeError);
    // An impact moves the clock, so a later swap cannot land before it.
    expect(() => onSwap(onImpact(quiet(0), 5000, rules), 1000, false, rules)).toThrow(RangeError);
  });

  it('measures a move exactly against its threshold', () => {
    const r = (n: bigint, d = 1n) => createRatio(n, d);
    expect(movedBy(r(1000n), r(1005n), rules.priceMove)).toBe(true);
    expect(movedBy(r(1000n), r(995n), rules.priceMove)).toBe(true);
    expect(movedBy(r(1000n), r(1004n), rules.priceMove)).toBe(false);
    expect(movedBy(r(0n), r(1n), rules.priceMove)).toBe(true);
    expect(movedBy(r(0n), r(0n), rules.priceMove)).toBe(false);
  });
});

describe('field groups and bounds', () => {
  const bounds = {
    delta: { busy: 15_000, active: 15_000, slow: 120_000 },
    none: { hot: 60_000, warm: 900_000, cooling: 21_600_000 },
  };
  it('never reads an exact group on a timer; delta follows class, none follows attention', () => {
    expect(waitBound('exact', 'busy', 'hot', bounds)).toBeNull();
    expect(waitBound('delta', 'slow', 'hot', bounds)).toBe(120_000);
    expect(waitBound('none', 'slow', 'warm', bounds)).toBe(900_000);
  });
  it('declares fee growth as none for every family and offers each family some group', () => {
    for (const family of POOL_FAMILIES) {
      expect(GROUP_MODES[family]['fee-growth']).toBe('none');
      expect(Object.keys(GROUP_MODES[family]).length).toBeGreaterThan(1);
    }
  });
});
