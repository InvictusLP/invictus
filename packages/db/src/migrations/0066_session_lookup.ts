import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The Rust api asks Postgres whose session a cookie is, on every request. `resume_session` cannot answer it: it moves
// `last_active_at` before the idle limit is looked at, and does not tell an ended session from one that never was. This
// one only reads, by the unique index on `token_hash`. The limits come from `system.settings` with the caller.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE FUNCTION users.find_session(token_hash bytea, idle_ms bigint, absolute_ms bigint)
  RETURNS TABLE (principal_id uuid, live boolean, touch_due boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.principal_id,
    s.revoked_at IS NULL AND s.last_active_at >= now() - find_session.idle_ms * interval '1 millisecond'
      AND s.created_at >= now() - find_session.absolute_ms * interval '1 millisecond',
    s.last_active_at <= now() - interval '1 minute'
  FROM users.sessions s WHERE s.token_hash = find_session.token_hash
$$;
REVOKE ALL ON FUNCTION users.find_session(bytea, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION users.find_session(bytea, bigint, bigint) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP FUNCTION users.find_session(bytea, bigint, bigint);');
}

export default { up, down } satisfies Migration;
