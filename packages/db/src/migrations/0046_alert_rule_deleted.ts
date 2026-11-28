import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A rule's notifications stay when the rule goes (they hold a foreign key to it, and the api has no DELETE), so a
// deleted rule is marked, not removed: it is hidden from the account and never evaluated. Adding a nullable column
// takes no table rewrite.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE alert.rules ADD COLUMN deleted_at timestamptz;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE alert.rules DROP COLUMN deleted_at;');
}

export default { up, down } satisfies Migration;
