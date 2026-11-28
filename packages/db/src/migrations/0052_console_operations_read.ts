import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers see which operations stand still, by kind, chain and status: never whose they are, what they
// asked or what the user was shown. Column grants keep the account and the request out of reach.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT (public_id, kind, chain_no, status, created_at, updated_at) ON execution.operations TO console;
CREATE POLICY maintainer_read ON execution.operations FOR SELECT TO console USING (true);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP POLICY maintainer_read ON execution.operations;
REVOKE SELECT (public_id, kind, chain_no, status, created_at, updated_at) ON execution.operations FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
