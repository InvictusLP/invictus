// `GET` and `PATCH /v1/me/settings`: account settings the server applies (ADR-0129, FR-092). Device preferences
// (panel sizes, recent pools, seen announcements) stay in the browser; the theme is dark only (owner, D-3).
import { z } from 'zod';
import { caip2, decimal, SPEEDS, slippage, units, unixSeconds } from '../common.ts';

/** A record of at most `max` entries; JSON Schema states the bound as `maxProperties`. */
function bounded<K extends z.ZodType<string>, V extends z.ZodType>(key: K, value: V, max: number) {
  return z
    .record(key, value)
    .refine((record) => Object.keys(record).length <= max, `at most ${max} entries`)
    .meta({ maxProperties: max });
}

const settingsShape = {
  slippagePercent: slippage,
  swapSlippagePercent: slippage,
  maxSwapLossPercent: decimal,
  priceImpactPercent: decimal,
  deadlineSeconds: z.literal([30, 60, 120, 300]),
  abortOnTickDrift: z.boolean(),
  priority: z.enum(SPEEDS),
  maxGasUsd: decimal.nullable(),
  /** Native base units kept for gas, per chain; null takes the server's value. */
  gasReserve: bounded(caip2, units, 10).nullable(),
  autoWrapNative: z.boolean(),
  zapAutoBalance: z.boolean(),
  exitAsset: z.enum(['auto', 'native', 'stable']),
  /** The review popup (FR-082); the checks never skip. */
  confirmTransactions: z.boolean(),
  displayCurrency: z.string().regex(/^[A-Z]{3}$/),
  explorers: bounded(caip2, z.string().min(1).max(40), 10),
  alerts: z.object({
    outOfRange: z.boolean(),
    nearEdge: z.boolean(),
    feesReady: z.boolean(),
    transactions: z.boolean(),
  }),
  /** Pair key to inverted (ADR-0129). */
  pairInversions: bounded(z.string().min(1).max(200), z.boolean(), 200),
};
export const settingsSchema = /* @__PURE__ */ z.object(settingsShape);

type Resettable<T extends z.ZodRawShape> = { [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>> };
function resettable<T extends z.ZodRawShape>(shape: T): Resettable<T> {
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [key, (schema as z.ZodType).nullable().optional()]),
  ) as unknown as Resettable<T>;
}

/** Any subset of the settings; `null` resets a field to its default (the row stores only what the user changed). */
export const settingsPatchSchema = /* @__PURE__ */ z
  .strictObject(resettable(settingsShape))
  .refine((patch) => Object.keys(patch).length > 0, 'nothing to change');

/** Optimistic locking: a stale `revision` is refused with 409 `stale_revision` (ADR-0056). */
export const settingsChangeSchema = /* @__PURE__ */ z.object({
  revision: z.number().int().nonnegative(),
  changes: settingsPatchSchema,
});

export const settingsDocumentSchema = /* @__PURE__ */ z.object({
  settings: settingsSchema,
  defaults: settingsSchema,
  bounds: z.record(
    z.string().max(64),
    z.union([z.object({ min: decimal, max: decimal }), z.object({ options: z.array(z.string().max(40)).max(20) })]),
  ),
  revision: z.number().int().nonnegative(),
  asOf: unixSeconds,
});

export type Settings = z.infer<typeof settingsSchema>;
export type SettingsDocument = z.infer<typeof settingsDocumentSchema>;
