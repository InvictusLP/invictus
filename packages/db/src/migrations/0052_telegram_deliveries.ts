import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// What the api serves the Telegram app: the pending deliveries from a given id on, with what opens the chat id (the
// identity's subject binds its encryption) and the time the notification was stored; and an acknowledgement that says
// whether the delivery exists. Both still run as their owner, since the app has no session and no account to scope by.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE POLICY definer ON alert.notifications FOR SELECT TO migrator USING (true);

DROP FUNCTION alert.pending_telegram(integer);
CREATE FUNCTION alert.pending_telegram(after uuid, max_rows integer)
  RETURNS TABLE (delivery_id uuid, subject text, chat_id_encrypted bytea, message jsonb, created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, i.subject, i.chat_id_encrypted, d.message, n.created_at
  FROM alert.deliveries d
  JOIN alert.notifications n ON n.id = d.notification_id AND n.principal_id = d.principal_id
  JOIN users.identities i ON i.principal_id = d.principal_id AND i.provider = 'telegram' AND i.unlinked_at IS NULL
  WHERE d.channel = 'telegram' AND d.status = 'pending' AND i.chat_id_encrypted IS NOT NULL
    AND (after IS NULL OR d.id > after)
  ORDER BY d.id LIMIT least(max_rows, 100)
$$;

DROP FUNCTION alert.ack_telegram(uuid, boolean, text);
CREATE FUNCTION alert.ack_telegram(delivery uuid, ok boolean, reason text)
  RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH done AS (
    UPDATE alert.deliveries SET status = CASE WHEN ok THEN 'acked' ELSE 'failed' END, acked_at = now(),
      attempts = attempts + 1, error = CASE WHEN ok THEN NULL ELSE left(reason, 200) END
    WHERE id = delivery AND channel = 'telegram' AND status = 'pending' RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM alert.deliveries WHERE id = delivery AND channel = 'telegram')
$$;

REVOKE EXECUTE ON FUNCTION alert.pending_telegram(uuid, integer), alert.ack_telegram(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION alert.pending_telegram(uuid, integer), alert.ack_telegram(uuid, boolean, text) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP FUNCTION alert.ack_telegram(uuid, boolean, text), alert.pending_telegram(uuid, integer);
CREATE FUNCTION alert.pending_telegram(max_rows integer)
  RETURNS TABLE (delivery_id uuid, chat_id_encrypted bytea, message jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, i.chat_id_encrypted, d.message
  FROM alert.deliveries d
  JOIN users.identities i ON i.principal_id = d.principal_id AND i.provider = 'telegram' AND i.unlinked_at IS NULL
  WHERE d.channel = 'telegram' AND d.status = 'pending' AND i.chat_id_encrypted IS NOT NULL
  ORDER BY d.id LIMIT least(max_rows, 100)
$$;
CREATE FUNCTION alert.ack_telegram(delivery uuid, ok boolean, reason text)
  RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE alert.deliveries SET status = CASE WHEN ok THEN 'acked' ELSE 'failed' END, acked_at = now(),
    attempts = attempts + 1, error = CASE WHEN ok THEN NULL ELSE left(reason, 200) END
  WHERE id = delivery AND channel = 'telegram' AND status = 'pending'
$$;
GRANT EXECUTE ON FUNCTION alert.pending_telegram(integer), alert.ack_telegram(uuid, boolean, text) TO api;
DROP POLICY definer ON alert.notifications;
`,
  );
}

export default { up, down } satisfies Migration;
