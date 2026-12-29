import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE POLICY telegram_rule_id ON alert.rules FOR SELECT TO migrator USING (true);
-- The pending (channel, id) partial index serves the page. The two joins use the notification and rule primary keys.
CREATE FUNCTION alert.telegram_delivery_details(max_rows integer, after_id uuid)
  RETURNS TABLE (delivery_id uuid, subject text, chat_id_encrypted bytea, message jsonb, created_at timestamptz,
                 notification_id text, alert_kind text, digest boolean, rule_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, i.subject, i.chat_id_encrypted, d.message, n.created_at, n.public_id, n.kind,
         n.payload ? 'digest', r.public_id
  FROM alert.deliveries d
  JOIN alert.notifications n ON n.id = d.notification_id AND n.principal_id = d.principal_id
  JOIN users.identities i ON i.principal_id = d.principal_id AND i.provider = 'telegram' AND i.unlinked_at IS NULL
  LEFT JOIN alert.rules r ON r.id = n.rule_id AND r.principal_id = n.principal_id AND r.deleted_at IS NULL
  WHERE d.channel = 'telegram' AND d.status = 'pending' AND i.chat_id_encrypted IS NOT NULL
    AND (after_id IS NULL OR d.id > after_id)
  ORDER BY d.id LIMIT greatest(0, least(max_rows, 51))
$$;
REVOKE ALL ON FUNCTION alert.telegram_delivery_details(integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION alert.telegram_delivery_details(integer, uuid) TO api;
`,
  );
}
async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP FUNCTION alert.telegram_delivery_details(integer, uuid);
DROP POLICY telegram_rule_id ON alert.rules;
`,
  );
}
export default { up, down } satisfies Migration;
