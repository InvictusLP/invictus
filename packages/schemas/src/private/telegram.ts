// What the Telegram app pulls and acknowledges (`/v1/telegram/deliveries`). The routes are for the app's service
// credential on the internal listener only.
import * as z from '../builders.ts';
import { cursor, nextCursor, publicId, unixSeconds } from '../common.ts';
import { inboxPageSchema } from './alerts.ts';

export const deliveryQuerySchema = /* @__PURE__ */ z.strictObject({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20).meta({ description: 'How many deliveries per page.' }),
});

/** One message for one Telegram user, until the app acknowledges it. */
export const deliverySchema = /* @__PURE__ */ z.strictObject({
  id: publicId,
  telegramUser: z
    .string()
    .regex(/^\d{1,20}$/)
    .meta({ description: 'The Telegram user id the message is for.' }),
  kind: z.enum(['alert', 'operation']).meta({ description: 'What it reports: an alert, or a change of an operation.' }),
  text: z.string().min(1).max(4096).meta({ description: 'The message, as text.' }),
  href: z
    .string()
    .max(300)
    .regex(/^\/(?!\/)/)
    .nullable()
    .meta({ description: 'A path of the web origin to continue on, or null.' }),
  notificationId: publicId.optional(),
  alertKind: inboxPageSchema.shape.items.element.shape.kind.optional(),
  digest: z.boolean().optional(),
  ruleId: publicId.nullable().optional(),
  createdAt: unixSeconds.meta({ description: 'When the delivery was stored, in unix seconds.' }),
});

/** Pending deliveries, oldest first. */
export const deliveryPageSchema = /* @__PURE__ */ z
  .object({ items: z.array(deliverySchema).max(50), nextCursor })
  .meta({ description: 'A page of pending deliveries, oldest first.' });

/** A one-time code the user types into the bot: Crockford base32 without I, L, O and U, so it is read and typed once. */
export const telegramLinkCodeSchema = /* @__PURE__ */ z
  .strictObject({
    code: z
      .string()
      .regex(/^[0-9A-HJKMNP-TV-Z]{8}$/)
      .meta({ description: 'The one-time code to send to the bot as `/start <code>`.' }),
    expiresAt: unixSeconds.meta({ description: 'When the code stops working, in unix seconds.' }),
  })
  .meta({ description: 'A one-time code that links a Telegram chat to this account.' });

/** What the bot sends when a chat redeems a code. */
export const telegramLinkSchema = /* @__PURE__ */ z
  .strictObject({
    code: telegramLinkCodeSchema.shape.code,
    telegramUser: z
      .string()
      .regex(/^\d{1,20}$/)
      .meta({ description: 'The Telegram user id that redeems the code.' }),
    chatId: z
      .string()
      .regex(/^-?\d{1,20}$/)
      .meta({ description: 'The chat the bot writes to for that user.' }),
  })
  .meta({ description: 'A chat redeeming a link code.' });

/** The Telegram user a command comes from; the api answers only for the account that user is linked to. */
export const telegramStatusQuerySchema = /* @__PURE__ */ z.strictObject({
  telegramUser: telegramLinkSchema.shape.telegramUser,
});

/** What the `/status` command shows: counts only, for the account linked to the asking Telegram user. */
export const telegramStatusSchema = /* @__PURE__ */ z
  .strictObject({
    unreadAlerts: z.number().int().nonnegative().meta({ description: 'Notifications not yet read.' }),
    activeRules: z.number().int().nonnegative().meta({ description: 'Alert rules that are not deleted.' }),
  })
  .meta({ description: 'The linked account at a glance.' });

export type TelegramLinkCode = z.infer<typeof telegramLinkCodeSchema>;
export type Delivery = z.infer<typeof deliverySchema>;
export type DeliveryPage = z.infer<typeof deliveryPageSchema>;
export type TelegramStatus = z.infer<typeof telegramStatusSchema>;
