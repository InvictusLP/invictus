import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// checked_at remains the last attempt for retry scheduling and revision ordering. Legacy successful rows can use
// checked_at as their observation time; legacy transient rows cannot recover it and must remain unavailable.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE market.pool_risks ADD COLUMN observed_at timestamptz;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE market.pool_risks DROP COLUMN observed_at;');
}

export default { up, down } satisfies Migration;
