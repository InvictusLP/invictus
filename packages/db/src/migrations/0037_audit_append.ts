import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The audit log is hash-chained: each row's hash covers the row and the hash before it. A caller that inserted rows itself
// could write any hash, so the only way in is this function, which serialises appends, takes the chain's head and
// computes the hash, and records the caller's address in the same call. No app role may insert into either table.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE FUNCTION audit.append(
  actor_kind text, actor_id uuid, action text, subject text, details jsonb, ip inet
) RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  head bytea;
  at timestamptz := clock_timestamp();
  new_hash bytea;
  new_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit.log', 0));
  SELECT l.hash INTO head FROM audit.log l ORDER BY l.id DESC LIMIT 1;
  head := coalesce(head, decode(repeat('00', 32), 'hex'));
  new_hash := sha256(head || convert_to(concat_ws('|', (at AT TIME ZONE 'UTC')::text, append.actor_kind, append.actor_id::text,
    append.action, coalesce(append.subject, ''), coalesce(append.details, '{}'::jsonb)::text), 'UTF8'));
  INSERT INTO audit.log (occurred_at, actor_kind, actor_id, action, subject, details, prev_hash, hash)
    VALUES (at, append.actor_kind, append.actor_id, append.action, append.subject,
            coalesce(append.details, '{}'::jsonb), head, new_hash)
    RETURNING id INTO new_id;
  IF append.ip IS NOT NULL THEN
    INSERT INTO audit.ips (audit_id, ip, recorded_at) VALUES (new_id, append.ip, at);
  END IF;
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION audit.append(text, uuid, text, text, jsonb, inet) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.append(text, uuid, text, text, jsonb, inet) TO api, worker, console;
REVOKE INSERT ON audit.log, audit.ips FROM api, worker, console;`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT INSERT ON audit.log, audit.ips TO api, worker, console;
DROP FUNCTION audit.append(text, uuid, text, text, jsonb, inet);`,
  );
}

export default { up, down } satisfies Migration;
