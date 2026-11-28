import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The answer a write gave, kept beside its key so a repeat of the write is answered with it. A key is claimed before the
// handler runs (status 0, a short life) and completed with the answer (its status, its body, the retention).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE system.idempotency_keys ADD COLUMN response types.payload;
GRANT UPDATE (route, request_hash, response_status, response, expires_at) ON system.idempotency_keys TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE UPDATE (route, request_hash, response_status, response, expires_at) ON system.idempotency_keys FROM api;
ALTER TABLE system.idempotency_keys DROP COLUMN response;
`,
  );
}

export default { up, down } satisfies Migration;
