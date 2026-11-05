import { describe, expect, it } from 'vitest';
import { type Counters, createBudget } from './guard.ts';

const memory = () => {
  const store = new Map<string, number>();
  const counters: Counters = {
    add: async (key, amount) => void store.set(key, (store.get(key) ?? 0) + amount),
    read: async (keys) => keys.map((key) => store.get(key) ?? 0),
  };
  return { store, counters };
};
const limits = { month_cap: 100, reserve: 0, stop_share: 0.9 };

describe('createBudget', () => {
  it('sums the month so far, today apart, and counts the days left including today', async () => {
    const { store, counters } = memory();
    store.set('test:budget:goplus:2026-11-01', 10);
    store.set('test:budget:goplus:2026-11-04', 5);
    store.set('test:budget:goplus:2026-11-05', 3);
    store.set('test:budget:goplus:2026-10-31', 999); // last month
    store.set('test:budget:honeypot:2026-11-05', 999); // another provider
    const budget = createBudget({ counters, env: 'test', limits: () => limits, now: () => Date.UTC(2026, 10, 5, 23) });
    expect(await budget.state('goplus')).toEqual({
      monthCap: 100,
      reserve: 0,
      stopShare: 0.9,
      usedBeforeToday: 15,
      usedToday: 3,
      daysLeft: 26,
    });
  });

  it('records a cost on the day it happens and ignores a call that cost nothing', async () => {
    const { store, counters } = memory();
    const budget = createBudget({ counters, env: 'test', limits: () => limits, now: () => Date.UTC(2026, 11, 31, 23) });
    await budget.record('goplus', 2);
    await budget.record('goplus', 0);
    expect([...store]).toEqual([['test:budget:goplus:2026-12-31', 2]]);
    expect((await budget.state('goplus')).daysLeft).toBe(1);
  });
});
