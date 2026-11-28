import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers read the contract checks and their mismatches; the worker and the indexer still write them.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT ON system.checks, system.check_mismatches TO console;
-- The latest check of each deployment and name.
CREATE INDEX ON system.checks (deployment_id, name, id DESC);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP INDEX system.checks_deployment_id_name_id_idx;
REVOKE SELECT ON system.checks, system.check_mismatches FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
