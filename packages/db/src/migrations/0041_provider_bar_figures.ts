import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A third party's bar has prices but no volume and no trade count, and the table stores that as NULL, never as 0. Only
// a provider bar may lack them: the check refuses any other row without all three. The check is added NOT VALID and
// stays so, because TimescaleDB refuses VALIDATE CONSTRAINT on a hypertable with columnstore enabled; it binds every
// new row, and the rows before it carried NOT NULL on all three columns, so none can break it.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE market.candles_htf
  ALTER COLUMN volume0 DROP NOT NULL,
  ALTER COLUMN volume1 DROP NOT NULL,
  ALTER COLUMN trades DROP NOT NULL;
ALTER TABLE market.candles_htf ADD CONSTRAINT candles_htf_figures
  CHECK (basis = 'provider' OR (volume0 IS NOT NULL AND volume1 IS NOT NULL AND trades IS NOT NULL)) NOT VALID;
`,
  );
}

// Provider bars cannot be kept without figures, so they go first.
async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DELETE FROM market.candles_htf WHERE basis = 'provider';
-- The owner has DELETE, but FORCE RLS otherwise restricts it to the SELECT policy.
ALTER TABLE market.candle_coverage NO FORCE ROW LEVEL SECURITY;
DELETE FROM market.candle_coverage WHERE basis = 'provider' AND resolution IN ('1h', '1d');
ALTER TABLE market.candle_coverage FORCE ROW LEVEL SECURITY;
ALTER TABLE market.candles_htf DROP CONSTRAINT candles_htf_figures;
ALTER TABLE market.candles_htf
  ALTER COLUMN volume0 SET NOT NULL,
  ALTER COLUMN volume1 SET NOT NULL,
  ALTER COLUMN trades SET NOT NULL;
`,
  );
}

export default { up, down } satisfies Migration;
