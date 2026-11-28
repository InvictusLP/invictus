import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers read the screening hits the api and the worker recorded, newest first.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT ON compliance.screenings TO console;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE SELECT ON compliance.screenings FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
