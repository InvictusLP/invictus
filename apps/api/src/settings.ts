import { z } from 'zod';

/** The `system.settings` value `api.runtime`; every field has a default below. */
const runtimeSettingsSchema = z
  .object({
    /** How long shutdown waits for running requests before it exits. */
    drainTimeoutMs: z.int().min(1000).max(300_000),
  })
  .strict();

/** The `system.settings` value `api.shed`: when the process refuses new work. */
const shedSettingsSchema = z
  .object({
    /** Event-loop delay above which requests are refused. */
    maxEventLoopDelayMs: z.int().min(10).max(10_000),
    maxHeapUsedBytes: z.int().min(64_000_000),
    /** Requests waiting for a database connection above which requests are refused. */
    maxPoolWaiting: z.int().min(0).max(10_000),
    retryAfterSeconds: z.int().min(1).max(60),
  })
  .strict();

export const settingsSchemas = { 'api.runtime': runtimeSettingsSchema, 'api.shed': shedSettingsSchema } as const;

export type ApiSettings = { [K in keyof typeof settingsSchemas]: z.infer<(typeof settingsSchemas)[K]> };

/** The limits of `api.shed` are accepted defaults pending measurement. */
export const defaultSettings = {
  'api.runtime': { drainTimeoutMs: 25_000 },
  'api.shed': { maxEventLoopDelayMs: 300, maxHeapUsedBytes: 1_500_000_000, maxPoolWaiting: 20, retryAfterSeconds: 1 },
} satisfies ApiSettings;
