import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A pool older than the index has no creation event to register it. The indexer adds it when it first emits, once its
// factory lists it back. `observed_block` is the block of that first event, never the pool's creation, which stays in
// `created_block` and unknown here. `verified_block` and `verified_hash` are the block whose state named the pool. A
// rollback below `observed_block` removes the pool. All three are null for a pool registered any other way.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `ALTER TABLE market.pools
       ADD COLUMN observed_block bigint,
       ADD COLUMN verified_block bigint,
       ADD COLUMN verified_hash types.bytes32,
       ADD CONSTRAINT pools_observation CHECK (num_nulls(observed_block, verified_block, verified_hash) IN (0, 3)
         AND observed_block <= verified_block) NOT VALID;`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `ALTER TABLE market.pools DROP CONSTRAINT pools_observation, DROP COLUMN verified_hash,
       DROP COLUMN verified_block, DROP COLUMN observed_block;`,
  );
}

export default { up, down } satisfies Migration;
