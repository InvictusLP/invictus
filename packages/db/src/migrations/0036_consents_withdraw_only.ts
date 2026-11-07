import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A consent is a record of what the user accepted: the api may add one and withdraw it, never rewrite its kind, text
// version or time.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE UPDATE ON users.consents FROM api;
GRANT UPDATE (withdrawn_at) ON users.consents TO api;`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE UPDATE (withdrawn_at) ON users.consents FROM api;
GRANT UPDATE ON users.consents TO api;`,
  );
}

export default { up, down } satisfies Migration;
