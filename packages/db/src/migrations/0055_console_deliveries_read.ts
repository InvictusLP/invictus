import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers see how the deliveries to a channel stand (pending, failed and why): never whose they are or what
// they say. Column grants keep the account, the notification and the rendered message out of reach.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT USAGE ON SCHEMA alert TO console;
GRANT SELECT (id, channel, status, error) ON alert.deliveries TO console;
CREATE POLICY maintainer_read ON alert.deliveries FOR SELECT TO console USING (true);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP POLICY maintainer_read ON alert.deliveries;
REVOKE SELECT (id, channel, status, error) ON alert.deliveries FROM console;
REVOKE USAGE ON SCHEMA alert FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
