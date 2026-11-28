import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers see what waits in the outbox and among inbound webhooks, never a payload or a key.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT (id, topic, created_at, dispatched_at) ON system.outbox TO console;
GRANT SELECT (provider, received_at, processed_at) ON system.inbound_webhooks TO console;
-- The webhooks not yet applied, oldest first.
CREATE INDEX ON system.inbound_webhooks (received_at) WHERE processed_at IS NULL;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP INDEX system.inbound_webhooks_received_at_idx;
REVOKE SELECT (id, topic, created_at, dispatched_at) ON system.outbox FROM console;
REVOKE SELECT (provider, received_at, processed_at) ON system.inbound_webhooks FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
