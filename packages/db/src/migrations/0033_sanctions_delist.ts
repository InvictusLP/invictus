import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// An address that leaves the sanctions list is deleted by the worker that copies the list each day.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'GRANT DELETE ON compliance.sanctioned_addresses TO worker;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'REVOKE DELETE ON compliance.sanctioned_addresses FROM worker;');
}

export default { up, down } satisfies Migration;
