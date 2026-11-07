import { UTCDate } from '@date-fns/utc';
import type { BudgetState, SecurityProvider } from '@invictus/providers';
import { addDays, differenceInCalendarDays, format, getDaysInMonth, startOfMonth } from 'date-fns';

/** Spend counters in the cache Redis, one per provider and UTC day. */
export type Counters = Readonly<{
  add: (key: string, amount: number) => Promise<void>;
  /** A key never written has spent nothing. */
  read: (keys: readonly string[]) => Promise<readonly number[]>;
}>;

export type Limits = Readonly<{ month_cap: number; reserve: number; stop_share: number }>;

const dayOf = (ms: number): string => format(new UTCDate(ms), 'yyyy-MM-dd');

/** Reads and records what each provider has spent this month, against the limits in the settings. */
export const createBudget = (options: {
  counters: Counters;
  env: string;
  limits: (provider: SecurityProvider) => Limits;
  now: () => number;
}) => {
  const key = (provider: SecurityProvider, ms: number) => `${options.env}:budget:${provider}:${dayOf(ms)}`;
  return {
    /** The month so far: one read of the month's day counters. */
    state: async (provider: SecurityProvider): Promise<BudgetState> => {
      const now = options.now();
      const date = new UTCDate(now);
      const monthStart = startOfMonth(date);
      const today = differenceInCalendarDays(date, monthStart);
      const spent = await options.counters.read(
        Array.from({ length: today + 1 }, (_, day) => key(provider, addDays(monthStart, day).getTime())),
      );
      const limits = options.limits(provider);
      return {
        monthCap: limits.month_cap,
        reserve: limits.reserve,
        stopShare: limits.stop_share,
        usedBeforeToday: spent.slice(0, today).reduce((sum, n) => sum + n, 0),
        usedToday: spent[today] ?? 0,
        daysLeft: getDaysInMonth(date) - today,
      };
    },
    record: (provider: SecurityProvider, cost: number): Promise<void> =>
      cost > 0 ? options.counters.add(key(provider, options.now()), cost) : Promise.resolve(),
  };
};

export type Budget = ReturnType<typeof createBudget>;
