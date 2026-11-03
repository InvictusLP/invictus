import { createRatio } from '@invictus/core';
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
});
