import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Counters, createBudget } from './guard.ts';

const memory = () => {
  const store = new Map<string, number>();
  const counters: Counters = {
    compareAndAdd: async (keys, expected, amount) => {
      if (keys.some((key, i) => (store.get(key) ?? 0) !== expected[i])) return false;
      const key = keys.at(-1);
      if (!key) throw new Error('No budget keys');
      store.set(key, (store.get(key) ?? 0) + amount);
      return true;
    },
    add: async (key, amount) => void store.set(key, (store.get(key) ?? 0) + amount),
    read: async (keys) => keys.map((key) => store.get(key) ?? 0),
  };
  return { store, counters };
};
const limits = { month_cap: 100, reserve: 0, stop_share: 0.9 };

describe('createBudget', () => {
  it('matches a calendar-walking oracle across month ends and leap years', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1996, max: 2400 }),
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 0, max: 86_399_999 }),
        async (year, month, timeOfDay) => {
          // Walk calendar dates, independently of the guard's millisecond arithmetic.
          const dates: string[] = [];
          const cursor = new Date(Date.UTC(year, month, 1));
          while (cursor.getUTCMonth() === month) {
            dates.push(cursor.toISOString().slice(0, 10));
            cursor.setUTCDate(cursor.getUTCDate() + 1);
          }
          // Every generated month exercises every day, including its last day.
          for (const [today, date] of dates.entries()) {
            const { counters, store } = memory();
            const keys = dates.slice(0, today + 1).map((day) => `test:budget:goplus:${day}`);
            for (const key of keys) store.set(key, 1);
            let readKeys: readonly string[] = [];
            const budget = createBudget({
              counters: {
                ...counters,
                read: async (keys) => {
                  readKeys = keys;
                  return counters.read(keys);
                },
              },
              env: 'test',
              limits: () => limits,
              now: () => Date.parse(`${date}T00:00:00.000Z`) + timeOfDay,
            });
            const state = await budget.state('goplus');
            expect(readKeys).toEqual(keys);
            expect(state.daysLeft).toBe(dates.slice(today).length);
            expect(state.usedBeforeToday).toBe(today);
            expect(state.usedToday).toBe(1);
            await budget.record('goplus', 2);
            expect(store.get(`test:budget:goplus:${date}`)).toBe(3);
          }
        },
      ),
      {
        examples: [
          [2000, 1, 0],
          [2100, 1, 86_399_999],
          [2024, 1, 86_399_999],
          [2026, 11, 0],
        ],
      },
    );
  });

  it('reserves shared spend across concurrent jobs and reconciles on the reserved day', async () => {
    const { counters } = memory();
    let now = Date.UTC(2026, 10, 30, 23);
    const options = {
      counters,
      env: 'test',
      limits: () => ({ month_cap: 10, reserve: 0, stop_share: 1 }),
      now: () => now,
    };
    const first = createBudget(options);
    const second = createBudget(options);
    const reservations = await Promise.all([first.reserve('codex', 6), second.reserve('codex', 6)]);
    expect(reservations.filter(Boolean)).toHaveLength(1);
    now += 86_400_000;
    const reconcile = reservations.find(Boolean);
    if (!reconcile) throw new Error('No reservation');
    await reconcile(2);
    now -= 86_400_000;
    expect((await first.state('codex')).usedToday).toBe(2);
    expect(await second.reserve('codex', 6)).toBeTypeOf('function');
  });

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
