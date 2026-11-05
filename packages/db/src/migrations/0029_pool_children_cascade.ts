import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A reorg past a pool's creation deletes the pool in the indexer's transaction. The rows the worker derived from it
// (its card, risks and windows) have no meaning without it, so they go with it: the indexer deletes only what it
// owns and the foreign keys carry the rest. The new keys are added NOT VALID, so the swap holds no scan of the tables;
// the next migration checks the rows that existed before.
// `pool_days` is a hypertable with columnstore enabled, whose constraints cannot be changed.
const CHILDREN = ['pool_cards', 'pool_risks', 'pool_windows'] as const;

const swap = (table: string, cascade: boolean) => `
ALTER TABLE market.${table}
  DROP CONSTRAINT ${table}_pool_id_fkey,
  ADD CONSTRAINT ${table}_pool_id_fkey FOREIGN KEY (pool_id) REFERENCES market.pools (pool_id)${cascade ? ' ON DELETE CASCADE' : ''} NOT VALID;`;

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, CHILDREN.map((table) => swap(table, true)).join('\n'));
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, CHILDREN.map((table) => swap(table, false)).join('\n'));
}

export default { up, down } satisfies Migration;
