import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers count accounts and sign-ups, from two columns of users.principals and nothing that names anyone.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT (created_at, status) ON users.principals TO console;
CREATE POLICY maintainer_read ON users.principals FOR SELECT TO console USING (true);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP POLICY maintainer_read ON users.principals;
REVOKE SELECT (created_at, status) ON users.principals FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
