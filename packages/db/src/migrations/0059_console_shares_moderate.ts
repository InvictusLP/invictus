import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers list the public share links and revoke one, never reading what it shows or whose it is: the card,
// the subject and the owner stay out of reach by column grants. A revoked link is not restored here.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT (id, public_id, kind, created_at, revoked_at) ON social.shares TO console;
GRANT UPDATE (revoked_at) ON social.shares TO console;
CREATE POLICY maintainer_read ON social.shares FOR SELECT TO console USING (true);
CREATE POLICY maintainer_revoke ON social.shares FOR UPDATE TO console USING (revoked_at IS NULL)
  WITH CHECK (revoked_at IS NOT NULL);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP POLICY maintainer_revoke ON social.shares;
DROP POLICY maintainer_read ON social.shares;
REVOKE UPDATE (revoked_at) ON social.shares FROM console;
REVOKE SELECT (id, public_id, kind, created_at, revoked_at) ON social.shares FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
