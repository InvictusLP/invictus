import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Coverage says where a writer looked at every swap, so a bucket inside it without a row had no trade. Three writers
// each own their rows, told apart by `source`, and Postgres holds the split: row-level policies let the indexer touch
// only its own rows and the worker only its history and provider rows. The ranges of one pool, resolution and basis
// never overlap, so two writers cannot both claim a stretch. The table has no rows yet, so adding the constraint scans
// nothing. The worker also repairs and fills candles, so it may write the lower-timeframe table and delete candles.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE market.candle_coverage
  ADD COLUMN source text NOT NULL DEFAULT 'indexer' CHECK (source IN ('indexer', 'history', 'provider')),
  ADD CONSTRAINT candle_coverage_basis_source CHECK ((basis = 'provider') = (source = 'provider')),
  ADD CONSTRAINT candle_coverage_no_overlap
    EXCLUDE USING gist (pool_id WITH =, resolution WITH =, basis WITH =, tstzrange(starts_at, ends_at) WITH &&);
ALTER TABLE market.candle_coverage ALTER COLUMN source DROP DEFAULT;
-- A provider range and our own may start together, so the basis is part of the key.
ALTER TABLE market.candle_coverage DROP CONSTRAINT candle_coverage_pkey,
  ADD PRIMARY KEY (pool_id, resolution, basis, starts_at);

ALTER TABLE market.candle_coverage ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY read ON market.candle_coverage FOR SELECT USING (true);
CREATE POLICY indexer_own ON market.candle_coverage TO indexer
  USING (source = 'indexer') WITH CHECK (source = 'indexer');
CREATE POLICY worker_own ON market.candle_coverage TO worker
  USING (source IN ('history', 'provider')) WITH CHECK (source IN ('history', 'provider'));

GRANT INSERT, UPDATE, DELETE ON market.candles_ltf, market.candles_htf, market.candle_coverage TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE DELETE ON market.candles_htf, market.candle_coverage FROM worker;
REVOKE INSERT, UPDATE, DELETE ON market.candles_ltf FROM worker;

DROP POLICY worker_own ON market.candle_coverage;
DROP POLICY indexer_own ON market.candle_coverage;
DROP POLICY read ON market.candle_coverage;
ALTER TABLE market.candle_coverage NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;

ALTER TABLE market.candle_coverage
  DROP CONSTRAINT candle_coverage_no_overlap,
  DROP CONSTRAINT candle_coverage_pkey,
  ADD PRIMARY KEY (pool_id, resolution, starts_at),
  DROP CONSTRAINT candle_coverage_basis_source;
ALTER TABLE market.candle_coverage DROP COLUMN source;
`,
  );
}

export default { up, down } satisfies Migration;
