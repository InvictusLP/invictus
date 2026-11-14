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
  block_number bigint CHECK (block_number >= 0),            -- the earliest block whose live data is wrong; NULL = rebuild the whole history
  PRIMARY KEY (chain_no, pool_id)
);
COMMENT ON TABLE market.pool_invalidations IS
  'Live-cache cleanup the indexer still owes: written in the transaction of a rollback or an audit deletion, removed once Redis is repaired. No pool foreign key: a deleted pool still owes its cleanup';
-- Recovery reads a chain's whole backlog in one query, by the primary key.
GRANT SELECT, INSERT, UPDATE, DELETE ON market.pool_invalidations TO indexer;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.pool_invalidations;');
}

export default { up, down } satisfies Migration;
