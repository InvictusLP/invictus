import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Checks the rows that existed before 0038 added the key. Alone it blocks no write; in one run with 0038 the runner's
// single transaction keeps 0038's lock through the scan, so on a large table apply it in a later run.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE execution.operations VALIDATE CONSTRAINT operations_recover_of_fkey;');
}

// Validation is not undone: the constraint stays, as 0038 left it.
async function down(): Promise<void> {}

export default { up, down } satisfies Migration;
