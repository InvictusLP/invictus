import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers read the screening hits the api and the worker recorded, newest first.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT ON compliance.screenings TO console;
CREATE INDEX ON compliance.screenings (checked_at DESC, id DESC) WHERE matched;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP INDEX compliance.screenings_checked_at_id_idx;
REVOKE SELECT ON compliance.screenings FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
