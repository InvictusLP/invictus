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
  thresholdPercent: decimal.optional(),
  levelUsd: decimal.optional(),
  direction: z.enum(['up', 'down', 'either']).optional(),
  windowSeconds: z.literal([300, 3600, 86_400]).optional(),
  metric: z.enum(['fee-apr', 'tvl', 'volume', 'liquidity']).optional(),
});

const clock = /* @__PURE__ */ z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const alertDeliverySchema = /* @__PURE__ */ z.object({
  channels: z
    .array(z.enum(['inbox', 'telegram']))
    .min(1)
    .max(2),
  cooldownSeconds: z.number().int().min(0).max(86_400),
  quietHours: z.object({ from: clock, to: clock, timeZone: z.string().min(1).max(64) }).nullable(),
  digest: z.enum(['off', 'daily']),
});

export const alertRuleInputSchema = /* @__PURE__ */ z.object({
  kind: z.enum(ALERT_KINDS),
  subject: subjectSchema.nullable(),
  condition: alertConditionSchema,
  delivery: alertDeliverySchema,
});

export const alertRuleSchema = /* @__PURE__ */ alertRuleInputSchema.extend({
  id: publicId,
  enabled: z.boolean(),
  mutedUntil: unixSeconds.nullable(),
  lastFiredAt: unixSeconds.nullable(),
  revision: z.number().int().nonnegative(),
});

/** A change of a rule by revision; a stale one is refused with 409 `stale_revision`. */
export const alertRuleUpdateSchema = /* @__PURE__ */ z.object({
  revision: z.number().int().nonnegative(),
  enabled: z.boolean().optional(),
  mutedUntil: unixSeconds.nullable().optional(),
  condition: alertConditionSchema.optional(),
  delivery: alertDeliverySchema.optional(),
});

export const alertRuleQuerySchema = /* @__PURE__ */ z.object({
  subject: z
    .string()
    .max('position:'.length + 200)
    .regex(/^(pool|position|token|trader|account):.+$/)
    .optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const alertRulePageSchema = /* @__PURE__ */ z.object({
  rules: z.array(alertRuleSchema).max(100),
  nextCursor,
  asOf: unixSeconds,
});

export const inboxQuerySchema = /* @__PURE__ */ z.object({
  unread: z.enum(['true']).optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** Notifications, newest first. `href` is a path of the web's own origin. */
export const inboxPageSchema = /* @__PURE__ */ z.object({
  items: z
    .array(
      z.object({
        id: publicId,
        kind: z.enum([...ALERT_KINDS, 'file', 'info']),
        title: z.string().max(120),
        subject: subjectSchema.nullable(),
        href: z
          .string()
          .max(300)
          .regex(/^\/(?!\/)/),
        at: unixSeconds,
        read: z.boolean(),
      }),
    )
    .max(50),
  unread: z.number().int().nonnegative(),
  nextCursor,
  asOf: unixSeconds,
});

/** Mark some notifications read, or all of them. */
export const inboxReadSchema = /* @__PURE__ */ z.union([
  z.strictObject({ ids: z.array(publicId).min(1).max(50) }),
  z.strictObject({ all: z.literal(true) }),
]);
export const inboxUnreadSchema = /* @__PURE__ */ z.object({ unread: z.number().int().nonnegative() });

export type AlertRule = z.infer<typeof alertRuleSchema>;
export type InboxPage = z.infer<typeof inboxPageSchema>;
