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
    /** How long the database keeps a chain's lease after a renewal. */
    leaseTtlMs: z.int().min(3000).max(300_000),
    /** How often the holder renews it, and how often a standby process asks for it. */
    leaseRenewMs: z.int().min(1000).max(100_000),
    /** The holder stops when no renewal was confirmed for this long, so it stops before the lease lapses. */
    leaseStopMs: z.int().min(2000).max(200_000),
  })
  .strict()
  .refine((value) => value.backoffMinMs <= value.backoffMaxMs, { message: 'backoffMinMs exceeds backoffMaxMs' })
  .refine((value) => value.leaseRenewMs < value.leaseStopMs && value.leaseStopMs < value.leaseTtlMs, {
    message: 'the lease must be renewed before the holder stops, and the holder must stop before it lapses',
  });

export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;

export const defaultRuntimeSettings: RuntimeSettings = {
  backoffMinMs: 1000,
  backoffMaxMs: 60_000,
  backoffFactor: 3,
  healthyMs: 10 * 60_000,
  crashLimit: 5,
  crashWindowMs: 10 * 60_000,
  drainTimeoutMs: 20_000,
  leaseTtlMs: 15_000,
  leaseRenewMs: 5000,
  leaseStopMs: 10_000,
};
