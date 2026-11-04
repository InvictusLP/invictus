import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A pool row needs its pair, and the indexer writes the pool from its creation event. The indexer inserts the pair of
// a new pool with a provisional orientation (low confidence); the worker, which owns orientation, changes it later
// through orientation_changes. The indexer never updates a pair.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'GRANT INSERT ON market.pairs TO indexer;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'REVOKE INSERT ON market.pairs FROM indexer;');
}

export default { up, down } satisfies Migration;
