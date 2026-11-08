import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.pool_invalidations (
  chain_no smallint NOT NULL,
  pool_id bigint NOT NULL,
  block_number bigint NOT NULL CHECK (block_number >= 0),
  PRIMARY KEY (chain_no, pool_id)
);
-- Recovery reads pending cleanup by chain, even after the pool itself was deleted (deliberately no pool FK).
GRANT SELECT, INSERT, UPDATE, DELETE ON market.pool_invalidations TO indexer;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.pool_invalidations;');
}

export default { up, down } satisfies Migration;
