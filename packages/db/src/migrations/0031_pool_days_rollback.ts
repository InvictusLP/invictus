import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// `pool_days` is a hypertable with columnstore enabled, so its key to `market.pools` cannot cascade. A reorg past a
// pool's creation deletes the pool in the indexer's transaction, so the indexer deletes that pool's days first. It
// only deletes: the worker stays the one writer of their values.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'GRANT DELETE ON market.pool_days TO indexer;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'REVOKE DELETE ON market.pool_days FROM indexer;');
}

export default { up, down } satisfies Migration;
