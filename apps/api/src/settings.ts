import { z } from 'zod';

/** The `system.settings` value `api.runtime`; every field has a default below. */
const runtimeSettingsSchema = z
  .object({
    /** How long shutdown waits for running requests before it exits. */
    drainTimeoutMs: z.int().min(1000).max(300_000),
  })
  .strict();

export const settingsSchemas = { 'api.runtime': runtimeSettingsSchema } as const;

export const defaultSettings = { 'api.runtime': { drainTimeoutMs: 25_000 } } satisfies {
  [K in keyof typeof settingsSchemas]: z.infer<(typeof settingsSchemas)[K]>;
};
