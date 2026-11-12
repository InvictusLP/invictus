import { deliverySchema } from '@invictus/contracts';
import { z } from 'zod';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';

type Row = {
  delivery_id: string;
  subject: string;
  chat_id_encrypted: Buffer;
  message: unknown;
  created_at: Date;
};

/** What the worker stores in `alert.deliveries.message`: the text and where to continue, as rendered for Telegram. */
const messageSchema = z.object({
  kind: deliverySchema.shape.kind,
  text: deliverySchema.shape.text,
  href: deliverySchema.shape.href,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The messages the bot has not yet acknowledged, oldest first, each for the chat it was linked from. A private chat's
 * id is its user's id, which is what the bot sends to. A row the api cannot open or read is left out and logged without
 * its content, so one bad row never blocks the queue; it stays pending until an operator looks at it.
 */
export const listDeliveries = handler('listDeliveries', async ({ services, telegramKeys, log }, { query }) => {
  if (!telegramKeys) throw new AppError(503, 'telegram_unavailable', 'Delivery is not available now');
  if (query.cursor !== undefined && !UUID.test(query.cursor)) throw new AppError(400, 'bad_cursor', 'Bad cursor');
  const { rows } = await services.pool.query<Row>('SELECT * FROM alert.pending_telegram($1, $2)', [
    query.limit + 1,
    query.cursor ?? null,
  ]);
  const items: z.infer<typeof deliverySchema>[] = [];
  for (const row of rows) {
    const chat = telegramKeys.openChat(row.chat_id_encrypted, row.subject);
    const message = messageSchema.safeParse(row.message);
    const parsed =
      chat && message.success
        ? deliverySchema.safeParse({
            id: row.delivery_id,
            telegramUser: chat,
            ...message.data,
            createdAt: Math.floor(row.created_at.getTime() / 1000),
          })
        : null;
    if (parsed?.success) items.push(parsed.data);
    else log.warn({ delivery: row.delivery_id }, 'a Telegram delivery cannot be served');
  }
  const page = items.slice(0, query.limit);
  const last = page.at(-1);
  return { items: page, nextCursor: items.length > page.length && last ? last.id : null };
});

/** Marks a delivery sent. One already acknowledged, or unknown, is the same answer, so a retry changes nothing. */
export const ackDelivery = handler('ackDelivery', async ({ services }, { path }) => {
  if (!UUID.test(path.id)) throw new AppError(404, 'not_found', 'No such delivery');
  await services.pool.query('SELECT alert.ack_telegram($1, true, NULL)', [path.id]);
  return undefined;
});
