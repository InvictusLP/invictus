import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The trace an outbox row was written in, as a W3C `traceparent`, so the job the dispatcher starts links back to the
// request. Absent for a row written outside a trace. A nullable column without a default adds no table rewrite; the
// constraint is added NOT VALID so no scan holds the table, and 0023 validates it. Neither identifier may be all zeros.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE system.outbox ADD COLUMN trace text;
ALTER TABLE system.outbox ADD CONSTRAINT outbox_trace_w3c
  CHECK (trace ~ '^00-(?!0{32}-)[0-9a-f]{32}-(?!0{16}-)[0-9a-f]{16}-[0-9a-f]{2}$') NOT VALID;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE system.outbox DROP COLUMN trace;');
}

export default { up, down } satisfies Migration;
