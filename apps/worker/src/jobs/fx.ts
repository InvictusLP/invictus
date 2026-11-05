import { type DB, type FiatRateRow, upsertFiatRates } from '@invictus/db';
import { type Deps, fiatRates } from '@invictus/providers';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

export type FxSettings = Readonly<{ tick_ms: number; currencies: readonly string[] }>;

export type FxReport = {
  source: string;
  written: number;
  /** Currencies asked that the source had no rate for; their stored rate, if any, is left to age. */
  missing: readonly string[];
};

/**
 * One read of the fiat rates: the first source of the allocation that answers, one row per currency it has. With no
 * answer it throws the reason so the job is retried and the failure is seen; it never writes a rate it did not read.
 * Safe to run twice: a currency has one row and an older observation never replaces a newer one.
 */
export const refreshFx = async (options: {
  settings: FxSettings;
  fetchDeps: Deps;
  write: (rows: readonly FiatRateRow[]) => Promise<void>;
}): Promise<FxReport> => {
  const { reading } = await fiatRates(options.fetchDeps, options.settings.currencies);
  if ('unavailable' in reading) throw new Error(`no fiat rates: ${reading.unavailable}`);
  const observedAt = new Date(reading.observedAt * 1000);
  const rows = Object.entries(reading.value.rates).map(([currency, rate]) => ({ currency, rate, observedAt }));
  await options.write(rows);
  return {
    source: reading.source,
    written: rows.length,
    missing: options.settings.currencies.filter((currency) => !(currency in reading.value.rates)),
  };
};

export type FxJobOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  fetchDeps: Deps;
  settings: () => FxSettings;
  onReport: (report: FxReport) => void;
}>;

/** The `fx` job: the rates read once per tick, hourly by default. */
export function createFx(options: FxJobOptions) {
  const handler: NonNullable<Handlers['fx']> = async () => {
    options.onReport(
      await refreshFx({
        settings: options.settings(),
        fetchDeps: options.fetchDeps,
        write: (rows) => upsertFiatRates(options.db, rows),
      }),
    );
  };
  return {
    handler,
    schedule: () => options.queues.schedule('fx', { hour: 0 }, options.settings().tick_ms),
  };
}
