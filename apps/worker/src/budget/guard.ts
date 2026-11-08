import type { BudgetState, SecurityProvider } from '@invictus/providers';

/** Spend counters in the cache Redis, one per provider and UTC day. */
export type Counters = Readonly<{
  add: (key: string, amount: number) => Promise<void>;
  /** A key never written has spent nothing. */
  read: (keys: readonly string[]) => Promise<readonly number[]>;
}>;

/** A provider with a monthly allowance: the security providers, and Codex for the bars of old days. */
export type Metered = SecurityProvider | 'codex';

export type Limits = Readonly<{ month_cap: number; reserve: number; stop_share: number }>;

const DAY_MS = 86_400_000;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Reads and records what each provider has spent this month, against the limits in the settings. */
export const createBudget = (options: {
  counters: Counters;
  env: string;
  limits: (provider: Metered) => Limits;
  now: () => number;
}) => {
  const key = (provider: Metered, ms: number) => `${options.env}:budget:${provider}:${dayOf(ms)}`;
  return {
    /** The month so far: one read of the month's day counters. */
    state: async (provider: Metered): Promise<BudgetState> => {
      const now = options.now();
      const date = new Date(now);
      const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
      const today = date.getUTCDate() - 1;
      const spent = await options.counters.read(
        Array.from({ length: today + 1 }, (_, day) => key(provider, monthStart + day * DAY_MS)),
      );
      const limits = options.limits(provider);
      return {
        monthCap: limits.month_cap,
        reserve: limits.reserve,
        stopShare: limits.stop_share,
        usedBeforeToday: spent.slice(0, today).reduce((sum, n) => sum + n, 0),
        usedToday: spent[today] ?? 0,
        daysLeft: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate() - today,
      };
    },
    record: (provider: Metered, cost: number): Promise<void> =>
      cost > 0 ? options.counters.add(key(provider, options.now()), cost) : Promise.resolve(),
  };
};

export type Budget = ReturnType<typeof createBudget>;
