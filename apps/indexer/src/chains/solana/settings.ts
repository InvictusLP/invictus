import { z } from 'zod';

/** The `system.settings` value `indexer.solana`; every field has a default below. */
export const solanaSettingsSchema = z
  .object({
    /** Milliseconds between two reads of the watched accounts. */
    pollMs: z.int().min(200).max(60_000),
    /** Accounts followed at once; the pools past it are dropped, hottest first kept. */
    maxTailed: z.int().min(1).max(5_000),
    /** Consecutive failed reads after which the tail runs degraded. */
    degradedAfter: z.int().min(1).max(100),
    /** Accounts followed while degraded. */
    degradedMaxTailed: z.int().min(1).max(5_000),
  })
  .strict()
  .refine((s) => s.degradedMaxTailed <= s.maxTailed, { message: 'degradedMaxTailed exceeds maxTailed' });

export type SolanaSettings = z.infer<typeof solanaSettingsSchema>;

export const defaultSolanaSettings: SolanaSettings = {
  pollMs: 1_000,
  maxTailed: 500,
  degradedAfter: 3,
  degradedMaxTailed: 50,
};
