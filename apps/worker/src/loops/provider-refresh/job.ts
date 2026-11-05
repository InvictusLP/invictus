import { type DB, readRiskTargets, upsertRisks } from '@invictus/db';
import { type Deps, SECURITY_PROVIDERS, type SecurityProvider } from '@invictus/providers';
import type { Kysely } from 'kysely';
import type { Budget } from '../../budget/guard.ts';
import { holdLease, type LeaseTiming } from '../../lease.ts';
import type { Handlers, Queues } from '../../queues.ts';
import { type ProviderRefreshReport, type ProviderRefreshSettings, refreshProvider } from './run.ts';

export type ProviderRefreshJobOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  budget: Budget;
  fetchDeps: Deps;
  /** The providers this process refreshes. */
  providers: readonly SecurityProvider[];
  settings: () => ProviderRefreshSettings & Readonly<{ tick_ms: number }>;
  lease: () => LeaseTiming;
  holder: string;
  now: () => number;
  onReport: (provider: SecurityProvider, report: ProviderRefreshReport) => void;
  onError: (error: unknown) => void;
}>;

/** The `provider-refresh` job: one pass per provider per tick, under the provider's lease. */
export function createProviderRefresh(options: ProviderRefreshJobOptions) {
  const { db } = options;

  const handler: NonNullable<Handlers['provider-refresh']> = async ({ provider }, { signal }) => {
    const known = SECURITY_PROVIDERS.find((id) => id === provider);
    if (!known || !options.providers.includes(known)) return;
    const lease = await holdLease(
      db,
      { kind: 'provider-refresh', scope: known, holder: options.holder },
      options.lease(),
      options.onError,
    );
    if (!lease) return;
    try {
      const report = await refreshProvider({
        provider: known,
        settings: options.settings(),
        fetchDeps: options.fetchDeps,
        now: options.now,
        targets: (query) => readRiskTargets(db, query),
        write: (rows) => upsertRisks(db, rows),
        budget: { state: () => options.budget.state(known), record: (cost) => options.budget.record(known, cost) },
        signal: AbortSignal.any([lease.signal, signal]),
      });
      options.onReport(known, report);
    } finally {
      await lease.release().catch(options.onError);
    }
  };

  return {
    handler,
    schedule: async () => {
      for (const provider of options.providers)
        await options.queues.schedule('provider-refresh', { provider, tick: 0 }, options.settings().tick_ms);
    },
  };
}
