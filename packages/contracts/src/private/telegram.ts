// What the Telegram app pulls and acknowledges (`/v1/telegram/deliveries`). The routes are for the app's service
// credential on the internal listener only.
import { z } from 'zod';
import { cursor, nextCursor, publicId, unixSeconds } from '../common.ts';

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
  createdAt: unixSeconds.meta({ description: 'When the delivery was stored, in unix seconds.' }),
});

/** Pending deliveries, oldest first. */
export const deliveryPageSchema = /* @__PURE__ */ z
  .object({ items: z.array(deliverySchema).max(50), nextCursor })
  .meta({ description: 'A page of pending deliveries, oldest first.' });

export type Delivery = z.infer<typeof deliverySchema>;
export type DeliveryPage = z.infer<typeof deliveryPageSchema>;
