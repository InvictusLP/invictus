import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The Rust api reads what is public as `readonly`, apart from the role that writes accounts. What a public answer needs
// beside market data: the settings, the announcements and which actions are on. None of them holds a user's row.
const TABLES = `system.settings, content.announcements, content.announcement_slides, content.banners,
  execution.action_flags`;
const SCHEMAS = 'system, content, execution';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT USAGE ON SCHEMA ${SCHEMAS} TO readonly;
GRANT SELECT ON ${TABLES} TO readonly;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE SELECT ON ${TABLES} FROM readonly;
REVOKE USAGE ON SCHEMA ${SCHEMAS} FROM readonly;
`,
  );
}

export default { up, down } satisfies Migration;
