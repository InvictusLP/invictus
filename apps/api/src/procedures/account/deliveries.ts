import { deliverySchema } from '@invictus/contracts';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';

type Row = {
  delivery_id: string;
  subject: string;
  chat_id_encrypted: Buffer;
  message: unknown;
  created: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The pending Telegram deliveries, oldest first, from the id the cursor carries (a delivery id). A delivery stays here
 * until it is acknowledged, so the app deduplicates by id. `telegramUser` is the chat id the delivery goes to, opened
 * with the chat key: the app sends to it, and in the private chats the bot serves it is the user's own id. A delivery
 * whose chat cannot be opened or whose message is not a message is left out and logged by id, never stopped on: one bad
 * row must not hold the rest. Without the chat key the call is 503.
 */
export const listDeliveries = handler('listDeliveries', async ({ telegramKeys, services, log }, { query }, _call) => {
  if (!telegramKeys) throw new AppError(503, 'telegram_unavailable', 'Deliveries are not available now');
  if (query.cursor !== undefined && !UUID.test(query.cursor))
    throw new AppError(400, 'invalid_cursor', 'Invalid cursor');
  const { rows } = await services.pool.query<Row>(
    `SELECT delivery_id, subject, chat_id_encrypted, message, extract(epoch FROM created_at)::bigint::text AS created
     FROM alert.pending_telegram($1, $2)`,
    [query.cursor ?? null, query.limit],
  );
  const items = rows.flatMap((row) => {
    const chat = telegramKeys.openChat(row.chat_id_encrypted, row.subject);
    const message = row.message as { kind?: unknown; text?: unknown; href?: unknown };
    const parsed = deliverySchema.safeParse({
      id: row.delivery_id,
      telegramUser: chat,
      kind: message.kind,
      text: message.text,
      href: message.href ?? null,
      createdAt: Number(row.created),
    });
    if (!parsed.success) {
      log.warn({ delivery: row.delivery_id }, 'a pending Telegram delivery was left out: it cannot be read');
      return [];
    }
    return [parsed.data];
  });
  return { items, nextCursor: rows.length === query.limit ? (rows.at(-1)?.delivery_id ?? null) : null };
});

/** Marks a delivery as sent; twice is once. A delivery that does not exist is 404. */
export const ackDelivery = handler('ackDelivery', async ({ services }, { path }, _call): Promise<undefined> => {
  if (!UUID.test(path.id)) throw new AppError(404, 'not_found', 'Not found');
  const { rows } = await services.pool.query<{ found: boolean }>('SELECT alert.ack_telegram($1, true, NULL) AS found', [
    path.id,
  ]);
  if (!rows[0]?.found) throw new AppError(404, 'not_found', 'Not found');
});
