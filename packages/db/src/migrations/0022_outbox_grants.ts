import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The indexer adds its outbox rows in the transaction of its batch, so it may insert into the outbox. A consumer
// records an event id in the transaction of its effect; the worker is the consumer that does. Neither role may change
// or delete a row it wrote.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT INSERT ON system.outbox TO indexer;
GRANT SELECT, INSERT ON system.processed_events TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE SELECT, INSERT ON system.processed_events FROM worker;
REVOKE INSERT ON system.outbox FROM indexer;
`,
  );
}

export default { up, down } satisfies Migration;
