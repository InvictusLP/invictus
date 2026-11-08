import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.pool_reserves (
  pool_id bigint NOT NULL,
  chain_no smallint NOT NULL,
  block_number bigint NOT NULL,
  event_index integer NOT NULL,
  block_time timestamptz NOT NULL,
  reserve0 types.uint256 NOT NULL,
  reserve1 types.uint256 NOT NULL,
  PRIMARY KEY (pool_id, block_number, event_index),
  FOREIGN KEY (pool_id, chain_no) REFERENCES market.pools (pool_id, chain_no)
);
-- Rollback deletes orphaned Syncs by chain and block.
CREATE INDEX ON market.pool_reserves (chain_no, block_number);
GRANT SELECT, INSERT, DELETE ON market.pool_reserves TO indexer;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.pool_reserves;');
}

export default { up, down } satisfies Migration;
