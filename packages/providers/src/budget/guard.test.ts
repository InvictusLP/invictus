import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type BudgetState, dailyAllowance, mayCall, type Spend, stretchedIntervalMs } from './guard.ts';

const month = { monthCap: 10_000, reserve: 1_000, stopShare: 0.9 };
const state = (extra: Partial<BudgetState> = {}): BudgetState => ({
  ...month,
  usedBeforeToday: 0,
  usedToday: 0,
  daysLeft: 30,
  ...extra,
});

describe('mayCall', () => {
  it('allows a call within the daily allowance and refuses one past it', () => {
    const allowance = dailyAllowance(state(), 'other'); // (10000 - 1000) / 30 = 300
    expect(allowance).toBe(300);
    expect(mayCall(state({ usedToday: 290 }), 10, 'other')).toBe(true);
    expect(mayCall(state({ usedToday: 291 }), 10, 'other')).toBe(false);
  });

  it('past the stop share only security calls go on, and none passes the cap', () => {
    const late = state({ usedBeforeToday: 9_100, daysLeft: 2 });
    expect(mayCall(late, 1, 'other')).toBe(false);
    // a call that would cross the share is refused too
    expect(mayCall(state({ usedBeforeToday: 8_950, daysLeft: 1 }), 100, 'other')).toBe(false);
    expect(mayCall(state({ usedBeforeToday: 8_950, daysLeft: 1 }), 100, 'security')).toBe(true);
    expect(mayCall(late, 100, 'security')).toBe(true);
    expect(mayCall(state({ usedBeforeToday: 9_950, daysLeft: 1 }), 100, 'security')).toBe(false);
  });

  it('never spends the reserve on other calls', () => {
    expect(dailyAllowance(state({ usedBeforeToday: 9_000, daysLeft: 1 }), 'other')).toBe(0);
    expect(mayCall(state({ usedBeforeToday: 9_000, daysLeft: 1 }), 1, 'other')).toBe(false);
  });
});

describe('stretchedIntervalMs', () => {
  it('keeps the interval within the allowance, stretches it in proportion past it, stops at zero', () => {
    expect(stretchedIntervalMs(60_000, 200, state())).toBe(60_000);
    expect(stretchedIntervalMs(60_000, 600, state())).toBe(120_000);
    expect(stretchedIntervalMs(60_000, 1, state({ usedBeforeToday: 9_000, daysLeft: 1 }))).toBe(
      Number.POSITIVE_INFINITY,
    );
  });
});

describe('a simulated month', () => {
  it('never passes the cap, whatever the costs and the mix of calls', () => {
    const call = fc.record({
      cost: fc.integer({ min: 1, max: 400 }),
      spend: fc.constantFrom<Spend>('security', 'other'),
    });
    fc.assert(
      fc.property(fc.array(fc.array(call, { maxLength: 60 }), { minLength: 30, maxLength: 31 }), (days) => {
        let usedBeforeToday = 0;
        let otherTotal = 0;
        days.forEach((calls, day) => {
          let usedToday = 0;
          for (const { cost, spend } of calls) {
            const now = { ...month, usedBeforeToday, usedToday, daysLeft: days.length - day };
            if (mayCall(now, cost, spend)) {
              usedToday += cost;
              if (spend === 'other') otherTotal += cost;
            }
          }
          usedBeforeToday += usedToday;
        });
        return usedBeforeToday <= month.monthCap && otherTotal <= month.monthCap - month.reserve;
      }),
    );
  });
});
