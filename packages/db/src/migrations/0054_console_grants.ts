import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The console role could insert and update every column of every `console` table: a maintainer's login, a passkey's
// public key and a session's token hash included. Each table now takes only the columns a flow of the console writes:
// adding a maintainer or changing its role or removing it; adding a passkey, counting its use or removing it; opening a
// session, touching it and ending it. Nothing is deleted. Keys and hashes, once written, never change.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE INSERT, UPDATE ON ALL TABLES IN SCHEMA console FROM console;
GRANT INSERT (name, login, role, added_by) ON console.maintainers TO console;
GRANT UPDATE (role, removed_at) ON console.maintainers TO console;
GRANT INSERT (maintainer_id, credential_id, public_key) ON console.passkeys TO console;
GRANT UPDATE (sign_count, removed_at) ON console.passkeys TO console;
GRANT INSERT (maintainer_id, token_hash, device_hash) ON console.sessions TO console;
GRANT UPDATE (last_active_at, ended_at) ON console.sessions TO console;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE INSERT, UPDATE ON ALL TABLES IN SCHEMA console FROM console;
GRANT INSERT, UPDATE ON ALL TABLES IN SCHEMA console TO console;
`,
  );
}

export default { up, down } satisfies Migration;
