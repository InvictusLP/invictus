import { createRatio } from '@invictus/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { acceptProviderBars, type ProviderBar } from './provider-bars.ts';

const r = (n: bigint) => createRatio(n, 1n);
const bar = (time: number, low = 1n, high = 3n): ProviderBar => ({
  time,
  quote: { open: r(2n), high: r(high), low: r(low), close: r(2n) },
});

describe('acceptProviderBars', () => {
  const own = [{ from: 600, to: 1200 }];
  it('keeps bars wholly before own coverage and reports each refusal with its reason', () => {
    const { accepted, rejected } = acceptProviderBars(
      [bar(0), bar(300), bar(360), bar(540), bar(600), bar(900), bar(60, 5n, 3n)],
      '5m',
      own,
    );
    expect(accepted.map((b) => b.time)).toEqual([0, 300]);
    expect(rejected.map((x) => [x.bar.time, x.reason])).toEqual([
      [360, 'not-aligned'],
      [540, 'not-aligned'],
      [600, 'inside-own-coverage'],
      [900, 'inside-own-coverage'],
      [60, 'not-aligned'],
    ]);
  });
  it('refuses a bar whose high and low contradict open and close', () => {
    expect(acceptProviderBars([bar(0, 5n, 3n)], '5m', []).rejected[0]?.reason).toBe('inconsistent');
  });
  it('accepts everything aligned and consistent when the pool has no own coverage yet', () => {
    expect(acceptProviderBars([bar(0), bar(300)], '5m', []).accepted).toHaveLength(2);
  });

  it('classifies every bar like a plain check of grid, prices and coverage start', () => {
    const price = fc.integer({ min: -2, max: 6 });
    const barArb = fc.record({
      time: fc.integer({ min: 0, max: 3000 }),
      open: price,
      high: price,
      low: price,
      close: price,
    });
    fc.assert(
      fc.property(
        fc.array(barArb, { maxLength: 20 }),
        fc.option(fc.integer({ min: 0, max: 3000 }), { nil: undefined }),
        (raw, ownStart) => {
          const bars: ProviderBar[] = raw.map((b) => ({
            time: b.time,
            quote: {
              open: r(BigInt(b.open)),
              high: r(BigInt(b.high)),
              low: r(BigInt(b.low)),
              close: r(BigInt(b.close)),
            },
          }));
          const own = ownStart === undefined ? [] : [{ from: ownStart, to: ownStart + 10 }];
          const got = acceptProviderBars(bars, '5m', own);
          const expectedAccepted: number[] = [];
          const expectedRejected: [number, string][] = [];
          for (const b of raw) {
            const reason =
              b.time % 300 !== 0
                ? 'not-aligned'
                : b.low < 0 || b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close)
                  ? 'inconsistent'
                  : ownStart !== undefined && b.time + 300 > ownStart
                    ? 'inside-own-coverage'
                    : undefined;
            if (reason) expectedRejected.push([b.time, reason]);
            else expectedAccepted.push(b.time);
          }
          expect(got.accepted.map((b) => b.time)).toEqual(expectedAccepted);
          expect(got.rejected.map((x) => [x.bar.time, x.reason])).toEqual(expectedRejected);
        },
      ),
      { numRuns: 300 },
    );
  });
});
