import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A constant-product pool whose swaps follow the stable curve (Aerodrome and Ramses stable pools) prices, quotes and
// shows its depth differently from the family's own curve, so the pool row says which it is. NULL is the family's own
// curve. Adding a nullable column takes no table rewrite.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `ALTER TABLE market.pools ADD COLUMN curve text CONSTRAINT pools_curve_check CHECK (curve IN ('stable'));
     ALTER TABLE market.pools ADD CONSTRAINT pools_curve_family CHECK (curve IS NULL OR family = 'reserve');`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    'ALTER TABLE market.pools DROP CONSTRAINT pools_curve_family; ALTER TABLE market.pools DROP COLUMN curve;',
  );
}

export default { up, down } satisfies Migration;
