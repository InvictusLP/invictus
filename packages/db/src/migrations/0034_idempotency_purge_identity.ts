import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'GRANT SELECT (principal_id, key) ON system.idempotency_keys TO worker;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'REVOKE SELECT (principal_id, key) ON system.idempotency_keys FROM worker;');
}

export default { up, down } satisfies Migration;
