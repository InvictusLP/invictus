import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Row-level security shows the api only the caller's own principal, so whether another account holds a username or a
// referral code is asked through a definer function that answers a yes or a no and nothing else.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE FUNCTION users.handle_taken(kind text, value text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE handle_taken.kind
    WHEN 'username' THEN EXISTS (SELECT 1 FROM users.principals WHERE lower(username) = lower(handle_taken.value))
    WHEN 'code' THEN EXISTS (SELECT 1 FROM users.principals WHERE lower(referral_code) = lower(handle_taken.value))
  END
$$;
REVOKE ALL ON FUNCTION users.handle_taken(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION users.handle_taken(text, text) TO api;`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP FUNCTION users.handle_taken(text, text);');
}

export default { up, down } satisfies Migration;
