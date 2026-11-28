import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The api opens a chat id with the key the identity's subject is bound to, so the queue function returns that subject
// beside the sealed chat, and the notification's time (read as its owner through a policy that serves this function). It pages after a delivery id, so a delivery the bot could not
// send never hides the ones behind it. The telegram app still has no database access.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE POLICY definer_telegram_read ON alert.notifications FOR SELECT TO migrator USING (true);
DROP FUNCTION alert.pending_telegram(integer);
CREATE FUNCTION alert.pending_telegram(max_rows integer, after_id uuid)
  RETURNS TABLE (delivery_id uuid, subject text, chat_id_encrypted bytea, message jsonb, created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, i.subject, i.chat_id_encrypted, d.message, n.created_at
  FROM alert.deliveries d
  JOIN alert.notifications n ON n.id = d.notification_id AND n.principal_id = d.principal_id
  JOIN users.identities i ON i.principal_id = d.principal_id AND i.provider = 'telegram' AND i.unlinked_at IS NULL
  WHERE d.channel = 'telegram' AND d.status = 'pending' AND i.chat_id_encrypted IS NOT NULL
    AND (after_id IS NULL OR d.id > after_id)
  ORDER BY d.id LIMIT least(max_rows, 100)
$$;
GRANT EXECUTE ON FUNCTION alert.pending_telegram(integer, uuid) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP FUNCTION alert.pending_telegram(integer, uuid);
DROP POLICY definer_telegram_read ON alert.notifications;
CREATE FUNCTION alert.pending_telegram(max_rows integer)
  RETURNS TABLE (delivery_id uuid, chat_id_encrypted bytea, message jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, i.chat_id_encrypted, d.message
  FROM alert.deliveries d
  JOIN users.identities i ON i.principal_id = d.principal_id AND i.provider = 'telegram' AND i.unlinked_at IS NULL
  WHERE d.channel = 'telegram' AND d.status = 'pending' AND i.chat_id_encrypted IS NOT NULL
  ORDER BY d.id LIMIT least(max_rows, 100)
$$;
GRANT EXECUTE ON FUNCTION alert.pending_telegram(integer) TO api;
`,
  );
}

export default { up, down } satisfies Migration;
