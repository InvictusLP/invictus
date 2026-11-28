import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A command comes from a chat that has no session, so the api finds the account of a linked Telegram identity through
// this one function and then reads as that account, under row-level security, like any other request. It returns the
// account of a live link and nothing else.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE FUNCTION users.principal_of_telegram(subject text)
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.principal_id FROM users.identities i
  WHERE i.provider = 'telegram' AND i.subject = principal_of_telegram.subject AND i.unlinked_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION users.principal_of_telegram(text) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP FUNCTION users.principal_of_telegram(text);');
}

export default { up, down } satisfies Migration;
