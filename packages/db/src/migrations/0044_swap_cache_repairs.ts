import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
-- Tombstones survive a pool deletion until its cached history has been cleared.
CREATE TABLE market.swap_cache_repairs (
  chain_no smallint NOT NULL,
  pool_id bigint NOT NULL,
  PRIMARY KEY (chain_no, pool_id)
);
-- The primary key serves the runner's pending repairs read by chain.
GRANT SELECT, INSERT, DELETE ON market.swap_cache_repairs TO indexer;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.swap_cache_repairs;');
}

export default { up, down } satisfies Migration;
