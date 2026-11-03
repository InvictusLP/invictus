import { z } from 'zod';

/** The `system.settings` value `indexer.runtime`; every field has a default below. */
export const runtimeSettingsSchema = z
  .object({
    /** The shortest wait before a runner restarts. */
    backoffMinMs: z.int().min(100).max(60_000),
    /** The longest wait before a runner restarts. */
    backoffMaxMs: z.int().min(1000).max(3_600_000),
    /** The next wait is drawn from `[backoffMinMs, previous wait × backoffFactor]`. */
    backoffFactor: z.int().min(2).max(10),
    /** A runner that lived this long before crashing starts the backoff over. */
    healthyMs: z.int().min(1000).max(86_400_000),
    /** Crashes within `crashWindowMs` that halt the chain. */
    crashLimit: z.int().min(2).max(100),
    crashWindowMs: z.int().min(1000).max(86_400_000),
    /** How long shutdown waits for runners to finish their batch. */
    drainTimeoutMs: z.int().min(1000).max(300_000),
  })
  .strict()
  .refine((value) => value.backoffMinMs <= value.backoffMaxMs, { message: 'backoffMinMs exceeds backoffMaxMs' });

export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;

export const defaultRuntimeSettings: RuntimeSettings = {
  backoffMinMs: 1000,
  backoffMaxMs: 60_000,
  backoffFactor: 3,
  healthyMs: 10 * 60_000,
  crashLimit: 5,
  crashWindowMs: 10 * 60_000,
  drainTimeoutMs: 20_000,
};
