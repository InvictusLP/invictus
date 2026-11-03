import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Checks the rows that existed before 0022 added the constraint; it takes a lock that blocks no write.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE system.outbox VALIDATE CONSTRAINT outbox_trace_w3c;');
}

// Validation is not undone: the constraint stays, as 0022 left it.
async function down(): Promise<void> {}

export default { up, down } satisfies Migration;
