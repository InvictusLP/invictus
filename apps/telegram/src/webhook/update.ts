import { z } from 'zod';

const id = z.number().int().safe();

/** The part of an update the bot reads: a private chat's text message. Anything else parses to nothing. */
const updateSchema = z.object({
  update_id: id.nonnegative(),
  message: z
    .object({
      from: z.object({ id: id.positive(), is_bot: z.boolean().optional() }),
      chat: z.object({ id, type: z.literal('private') }),
      text: z.string().max(4096),
    })
    .optional(),
});

export type TextMessage = {
  readonly updateId: number;
  readonly telegramUser: string;
  readonly chatId: string;
  readonly text: string;
};

/** The text message an update carries, or null for any other update (edits, groups, media, bots). */
export function textMessageOf(body: unknown): TextMessage | null {
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success || !parsed.data.message || parsed.data.message.from.is_bot) return null;
  const { update_id: updateId, message } = parsed.data;
  return { updateId, telegramUser: String(message.from.id), chatId: String(message.chat.id), text: message.text };
}

/** The key an update's effects are written under, so Telegram's redelivery of it changes nothing twice. */
export function idempotencyKey(updateId: number): string {
  return `telegram-update-${updateId}`;
}
