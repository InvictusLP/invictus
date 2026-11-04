import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// market.pairs is the worker's; the indexer inserts a new pool's provisional pair, never updates. A pool row needs its
// pair and the indexer writes the pool from its creation event, so it inserts the pair oriented provisionally (address
// order, low confidence, registry version 0) and leaves an existing pair alone; the worker, which owns orientation,
// changes it later through orientation_changes.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'GRANT INSERT ON market.pairs TO indexer;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'REVOKE INSERT ON market.pairs FROM indexer;');
}

export default { up, down } satisfies Migration;
