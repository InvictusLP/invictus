import { z } from 'zod';

const budget = z.object({ concurrency: z.int().min(1).max(256), queue: z.int().min(0).max(10_000) }).strict();

/** The `system.settings` value for the transport; every field has a default below. */
export const transportSettingsSchema = z
  .object({
    timeoutMs: z.int().min(100).max(120_000),
    maxResponseBytes: z
      .int()
      .min(1024)
      .max(256 * 1024 * 1024),
    failureThreshold: z.int().min(1).max(100),
    /** How long a breaker stays open before one trial call; also how soon a higher tier is tried again. */
    openMs: z.int().min(1000).max(3_600_000),
    /** How long an endpoint is off after a fatal answer (401, 402, 403, quota). */
    disableMs: z.int().min(1000).max(86_400_000),
    live: budget,
    backfill: budget,
    send: budget,
  })
  .strict();

export type TransportSettings = z.infer<typeof transportSettingsSchema>;

export const defaultTransportSettings: TransportSettings = {
  timeoutMs: 12_000,
  maxResponseBytes: 64 * 1024 * 1024,
  failureThreshold: 4,
  openMs: 60_000,
  disableMs: 15 * 60_000,
  live: { concurrency: 16, queue: 256 },
  backfill: { concurrency: 4, queue: 64 },
  send: { concurrency: 4, queue: 16 },
};
