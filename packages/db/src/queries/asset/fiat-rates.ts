import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type FiatRateRow = Readonly<{
  /** ISO 4217 code, upper case. */
  currency: string;
  /** Units of the currency per US dollar, as decimal text; strictly positive. */
  rate: string;
  observedAt: Date;
}>;

// Write path: one row per currency, replaced by a newer observation only; a retry or a replay writes the same row.
export const upsertFiatRates = async (db: Kysely<DB>, rows: readonly FiatRateRow[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO asset.fiat_rates (currency, rate, observed_at)
    SELECT currency, rate, observed_at
    FROM jsonb_to_recordset(${JSON.stringify(
      rows.map((r) => ({ currency: r.currency, rate: r.rate, observed_at: r.observedAt.toISOString() })),
    )}::jsonb) AS x(currency text, rate numeric, observed_at timestamptz)
    ON CONFLICT (currency) DO UPDATE SET rate = excluded.rate, observed_at = excluded.observed_at
    WHERE asset.fiat_rates.observed_at <= excluded.observed_at`.execute(db);
};
