import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Checks the rows that existed before 0038 added the constraints. The runner commits 0038 before 0039 starts,
// releasing 0038's lock before the validation scan. VALIDATE CONSTRAINT does not block concurrent writes.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE execution.operations
  VALIDATE CONSTRAINT operations_signer_check,
  VALIDATE CONSTRAINT operations_review_version_check,
  VALIDATE CONSTRAINT operations_recover_of_fkey;
`,
  );
}

// Validation is not undone: the constraints stay, as 0038 left it.
async function down(): Promise<void> {}

export default { up, down } satisfies Migration;
