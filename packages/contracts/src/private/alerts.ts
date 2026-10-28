// Alert rules (`/v1/me/alerts`, FR-100..103) and the inbox their notifications land in (`/v1/me/inbox`). Account-wide
// switches live in settings.
import { z } from 'zod';
import { decimal, nextCursor, publicId, subjectSchema, unixSeconds } from '../common.ts';

export const ALERT_KINDS = [
  'out-of-range',
  'back-in-range',
  'near-edge',
  'fees-ready',
  'value-moved',
  'closed-elsewhere',
  'price-level',
  'price-move',
  'pool-metric',
  'new-pool',
  'token-change',
  'transaction',
  'funds-moved',
  'new-login',
  'key-export',
  'source-stale',
] as const;

/** Per kind; the API checks the fields a kind needs. */
export const alertConditionSchema = /* @__PURE__ */ z.strictObject({
  thresholdPercent: decimal.optional().meta({ description: 'The change that fires the rule, in percent.' }),
  levelUsd: decimal.optional().meta({ description: 'The price level that fires the rule, in US dollars.' }),
  direction: z
    .enum(['up', 'down', 'either'])
    .optional()
    .meta({ description: 'Fire on a move up, down, or either way.' }),
  windowSeconds: z
    .literal([300, 3600, 86_400])
    .optional()
    .meta({ description: 'The window a change is measured over, in seconds.' }),
  metric: z
    .enum(['fee-apr', 'tvl', 'volume', 'liquidity'])
    .optional()
    .meta({ description: 'The pool figure a pool-metric rule watches.' }),
});

const clock = /* @__PURE__ */ z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const alertDeliverySchema = /* @__PURE__ */ z.object({
  channels: z
    .array(z.enum(['inbox', 'telegram']))
    .min(1)
    .max(2)
    .meta({ description: 'Where a notification is delivered: the inbox, Telegram, or both.' }),
  cooldownSeconds: z
    .number()
    .int()
    .min(0)
    .max(86_400)
    .meta({ description: 'The least time between two notifications of the rule, in seconds.' }),
  quietHours: z
    .object({
      from: clock.meta({ description: 'When quiet hours start, as HH:MM.' }),
      to: clock.meta({ description: 'When quiet hours end, as HH:MM.' }),
      timeZone: z
        .string()
        .min(1)
        .max(64)
        .meta({ description: 'The IANA time zone of from and to.', examples: ['Asia/Jakarta'] }),
    })
    .nullable()
    .meta({ description: 'Hours in which no notification is sent; null for none.' }),
  digest: z.enum(['off', 'daily']).meta({ description: 'Send each notification at once, or a daily digest.' }),
});

export const alertRuleInputSchema = /* @__PURE__ */ z
  .object({
    kind: z.enum(ALERT_KINDS).meta({ description: 'What the rule watches.' }),
    subject: subjectSchema.nullable().meta({ description: 'What the rule is about; null for an account-wide rule.' }),
    condition: alertConditionSchema.meta({ description: 'When the rule fires; the fields its kind needs.' }),
    delivery: alertDeliverySchema.meta({ description: 'How its notifications are delivered.' }),
  })
  .meta({ description: 'A new alert rule.' });

export const alertRuleSchema = /* @__PURE__ */ alertRuleInputSchema
  .extend({
    id: publicId.meta({ description: "The rule's id." }),
    enabled: z.boolean().meta({ description: 'False while the rule is switched off.' }),
    mutedUntil: unixSeconds
      .nullable()
      .meta({ description: 'Until when the rule is muted, in Unix seconds; null when it is not.' }),
    lastFiredAt: unixSeconds
      .nullable()
      .meta({ description: 'When the rule last fired, in Unix seconds; null if never.' }),
    revision: z.number().int().nonnegative().meta({ description: 'The revision to send with a change.' }),
  })
  .meta({ description: 'An alert rule of the account.' });

/** A change of a rule by revision; a stale one is refused with 409 `stale_revision`. */
export const alertRuleUpdateSchema = /* @__PURE__ */ z
  .object({
    revision: z
      .number()
      .int()
      .nonnegative()
      .meta({ description: 'The revision the change was made on; a stale one is 409 stale_revision.' }),
    enabled: z.boolean().optional().meta({ description: 'Switch the rule on or off.' }),
    mutedUntil: unixSeconds
      .nullable()
      .optional()
      .meta({ description: 'Mute the rule until this Unix time in seconds; null unmutes it.' }),
    condition: alertConditionSchema.optional().meta({ description: 'The new condition.' }),
    delivery: alertDeliverySchema.optional().meta({ description: 'The new delivery.' }),
  })
  .meta({ description: 'A change of an alert rule, made on its current revision.' });

export const alertRuleQuerySchema = /* @__PURE__ */ z.object({
  subject: z
    .string()
    .max('position:'.length + 200)
    .regex(/^(pool|position|token|trader|account):.+$/)
    .optional()
    .meta({ description: 'Only rules about this subject, as type:id.' }),
  cursor: z.string().min(1).max(64).optional().meta({ description: 'The nextCursor of the previous page.' }),
  limit: z.coerce.number().int().min(1).max(100).default(50).meta({ description: 'How many rules per page.' }),
});

export const alertRulePageSchema = /* @__PURE__ */ z
  .object({
    rules: z.array(alertRuleSchema).max(100).meta({ description: "The account's alert rules." }),
    nextCursor,
    asOf: unixSeconds.meta({ description: 'When this answer was read, in Unix seconds.' }),
  })
  .meta({ description: "A page of the account's alert rules." });

export const inboxQuerySchema = /* @__PURE__ */ z.object({
  unread: z.enum(['true']).optional().meta({ description: 'Only unread notifications, when `true`.' }),
  cursor: z.string().min(1).max(64).optional().meta({ description: 'The nextCursor of the previous page.' }),
  limit: z.coerce.number().int().min(1).max(50).default(20).meta({ description: 'How many notifications per page.' }),
});

/** Notifications, newest first. `href` is a path of the web's own origin. */
export const inboxPageSchema = /* @__PURE__ */ z
  .object({
    items: z
      .array(
        z.object({
          id: publicId,
          kind: z
            .enum([...ALERT_KINDS, 'file', 'info'])
            .meta({ description: 'What the notification is: an alert kind, a file ready, or information.' }),
          title: z.string().max(120).meta({ description: 'The notification text.' }),
          subject: subjectSchema.nullable(),
          href: z
            .string()
            .max(300)
            .regex(/^\/(?!\/)/),
          at: unixSeconds.meta({ description: 'When it was sent, in Unix seconds.' }),
          read: z.boolean().meta({ description: 'True once read.' }),
        }),
      )
      .max(50)
      .meta({ description: 'Notifications, newest first.' }),
    unread: z.number().int().nonnegative().meta({ description: 'How many notifications are unread.' }),
    nextCursor,
    asOf: unixSeconds.meta({ description: 'When this answer was read, in Unix seconds.' }),
  })
  .meta({ description: "A page of the account's notifications, newest first." });

/** Mark some notifications read, or all of them. */
export const inboxReadSchema = /* @__PURE__ */ z
  .union([
    z.strictObject({ ids: z.array(publicId).min(1).max(50).meta({ description: 'The notifications to mark read.' }) }),
    z.strictObject({ all: z.literal(true).meta({ description: 'Mark every notification read.' }) }),
  ])
  .meta({ description: 'The notifications to mark read: some by id, or all.' });
export const inboxUnreadSchema = /* @__PURE__ */ z
  .object({ unread: z.number().int().nonnegative().meta({ description: 'How many notifications are unread.' }) })
  .meta({ description: 'How many notifications are unread.' });

export type AlertRule = z.infer<typeof alertRuleSchema>;
export type InboxPage = z.infer<typeof inboxPageSchema>;
