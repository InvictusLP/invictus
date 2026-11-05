import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Checks the rows that existed before 0025 added the constraint. Alone it blocks no write; in one run with 0025 the
// runner's single transaction keeps 0025's lock through the scan, so on a large table apply it in a later run.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE asset.risks VALIDATE CONSTRAINT risks_attempts_nonnegative;');
}

// Validation is not undone: the constraint stays, as 0025 left it.
async function down(): Promise<void> {}

export default { up, down } satisfies Migration;
