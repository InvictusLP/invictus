// `GET` and `PATCH /v1/me/settings`: account settings the server applies. Device preferences
// (panel sizes, recent pools, seen announcements) stay in the browser; the theme is dark only.
import * as z from '../builders.ts';
import { chainSlug, decimal, SPEEDS, slippage, units, unixSeconds } from '../common.ts';

/** A record of at most `max` entries, any of its keys left out; JSON Schema states the bound as `maxProperties`. */
function bounded<K extends z.ZodType<string>, V extends z.ZodType>(key: K, value: V, max: number) {
  return z
    .partialRecord(key, value)
    .refine((record) => Object.keys(record).length <= max, `at most ${max} entries`)
    .meta({ maxProperties: max });
}

const settingsShape = {
  slippagePercent: slippage.meta({
    description:
      "The most a price may move against a deposit, zap or withdrawal before it is refused, in percent, or auto by the token's category.",
  }),
  swapSlippagePercent: slippage.meta({
    description: "The same for a swap, in percent, or auto by the token's category.",
  }),
  maxSwapLossPercent: decimal.meta({
    description: 'The most a fallback route may pay below the best route when that one fails, in percent.',
  }),
  priceImpactPercent: decimal.meta({
    description: 'The most a trade may move the price before it is refused, in percent.',
  }),
  deadlineSeconds: z
    .literal([30, 60, 120, 300])
    .meta({ description: 'How long a transaction may wait to be included before it is dropped, in seconds.' }),
  abortOnTickDrift: z.boolean().meta({
    description: "Call off a deposit when the pool's price leaves the tick it was quoted at before it lands.",
  }),
  priority: z.enum(SPEEDS).meta({ description: 'How much is paid for a transaction to be included sooner.' }),
  maxGasUsd: decimal
    .nullable()
    .meta({ description: 'The most one transaction may cost in network fees, in US dollars; null for no limit.' }),
  /** Native base units kept for gas, per chain; null takes the server's value. */
  gasReserve: bounded(chainSlug, units, 10)
    .nullable()
    .meta({ description: "Native coin kept for gas per chain, in base units; null takes the server's value." }),
  autoWrapNative: z
    .boolean()
    .meta({ description: 'Wrap and unwrap the native coin when a pool needs the wrapped token.' }),
  zapAutoBalance: z
    .boolean()
    .meta({ description: 'Swap a deposit to the ratio the pool needs before adding liquidity.' }),
  exitAsset: z
    .enum(['auto', 'native', 'stable'])
    .meta({ description: 'What a position is paid out in when it is closed.' }),
  /** The review popup; the checks never skip. */
  confirmTransactions: z
    .boolean()
    .meta({ description: 'Show each transaction for a last look before it is sent; the checks run either way.' }),
  displayCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .meta({ description: 'The fiat currency figures are shown in, as an ISO 4217 code.' }),
  explorers: bounded(chainSlug, z.string().min(1).max(40), 10).meta({
    description: 'The block explorer chosen per chain; a chain left out uses its default.',
  }),
  alerts: z
    .object({
      outOfRange: z.boolean().meta({ description: 'When a position leaves its range.' }),
      nearEdge: z.boolean().meta({ description: "When a position's price nears an end of its range." }),
      feesReady: z.boolean().meta({ description: "When a position's fees are ready to collect." }),
      transactions: z.boolean().meta({ description: 'When a transaction of the account is included or fails.' }),
    })
    .meta({ description: 'Account-wide notifications to receive.' }),
  /** Pair key to inverted. */
  pairInversions: bounded(z.string().min(1).max(200), z.boolean(), 200).meta({
    description: 'Pairs the user shows the other way round, by pair key.',
  }),
};
export const settingsSchema = /* @__PURE__ */ z
  .object(settingsShape)
  .meta({ description: "The account's settings the server applies." });

type Resettable<T extends z.ZodRawShape> = { [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>> };
function resettable<T extends z.ZodRawShape>(shape: T): Resettable<T> {
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [
      key,
      // The description is set again on the wrapper: OpenAPI reads it from the property, not from inside anyOf.
      (schema as z.ZodType)
        .nullable()
        .optional()
        .meta({ description: (schema as z.ZodType).description }),
    ]),
  ) as unknown as Resettable<T>;
}

/** Any subset of the settings; `null` resets a field to its default (the row stores only what the user changed). */
export const settingsPatchSchema = /* @__PURE__ */ z
  .strictObject({
    ...resettable(settingsShape),
    maxGasUsd: decimal.or(z.literal('off')).nullable().optional().meta({
      description: 'The network fee limit in US dollars; off for no limit, null to reset to the default.',
    }),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'nothing to change');

/** Optimistic locking: a stale `revision` is refused with 409 `stale_revision`. */
export const settingsChangeSchema = /* @__PURE__ */ z
  .object({
    revision: z
      .number()
      .int()
      .nonnegative()
      .meta({ description: 'The revision the change was made on; a stale one is 409 stale_revision.' }),
    changes: settingsPatchSchema.meta({ description: 'The settings to change; null resets one to its default.' }),
  })
  .meta({ description: 'A change of some settings, made on the current revision.' });

export const settingsDocumentSchema = /* @__PURE__ */ z
  .object({
    settings: settingsSchema.meta({ description: "The account's settings, defaults filled in." }),
    defaults: settingsSchema.meta({ description: "Every setting's default." }),
    bounds: z
      .record(
        z.string().max(64),
        z.union([z.object({ min: decimal, max: decimal }), z.object({ options: z.array(z.string().max(40)).max(20) })]),
      )
      .meta({ description: 'Per setting, its allowed range or options.' }),
    revision: z.number().int().nonnegative().meta({ description: 'The revision to send with a change.' }),
    asOf: unixSeconds.meta({ description: 'When this answer was read, in Unix seconds.' }),
  })
  .meta({ description: "The account's settings with their defaults, bounds and revision." });

export type Settings = z.infer<typeof settingsSchema>;
export type SettingsDocument = z.infer<typeof settingsDocumentSchema>;
