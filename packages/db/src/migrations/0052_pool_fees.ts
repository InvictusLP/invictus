import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.pool_fees (
  pool_id     bigint PRIMARY KEY REFERENCES market.pools,
  fee_ppb     types.ppb NOT NULL,
  observed_at timestamptz NOT NULL
);
COMMENT ON TABLE market.pool_fees IS
  'The fee a pool charges now, read from its contract by the worker, for the pools whose creation event does not carry one (Solidly pools); the swap quote uses it only while it is fresh';
-- The worker writes it by the primary key; the api reads one pool's row by the same key.
GRANT SELECT, INSERT, UPDATE ON market.pool_fees TO worker;
GRANT SELECT ON market.pool_fees TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.pool_fees;');
}

export default { up, down } satisfies Migration;
