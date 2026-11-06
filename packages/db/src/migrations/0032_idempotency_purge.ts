import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The api writes a key for every call; the worker deletes the expired ones, a batch at a time, and reads only the expiry.
// The index serves that delete (the oldest expiry first) and is built on a table that holds only a day of keys at most.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT (expires_at), DELETE ON system.idempotency_keys TO worker;
CREATE INDEX idempotency_keys_expires_at_idx ON system.idempotency_keys (expires_at);  -- the worker's purge`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP INDEX system.idempotency_keys_expires_at_idx;
REVOKE SELECT (expires_at), DELETE ON system.idempotency_keys FROM worker;`,
  );
}

export default { up, down } satisfies Migration;
