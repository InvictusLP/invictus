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
    /** Signatures asked for in one read of a pool's history. */
    swapPage: z.int().min(1).max(1_000),
    /** Pages read for one pool in one poll; a pool with more new swaps than this reports a gap. */
    swapPages: z.int().min(1).max(20),
    /** Attempts to read finalized swaps for a confirmed account change. */
    swapAttempts: z.int().min(1).max(20).default(6),
    /** Initial retry delay; doubled on each retry and capped at 60 seconds. */
    swapRetryMs: z.int().min(200).max(60_000).default(1_000),
    /** Transactions read at once for one pool. */
    swapConcurrency: z.int().min(1).max(16),
    /** Tick arrays read for one CLMM pool's depth; a pool with more initialised arrays has no stored depth. */
    depthMaxArrays: z.int().min(1).max(2_000).default(64),
    /** Minimum milliseconds between two depth reads of one pool. */
    depthRefreshMs: z.int().min(1_000).max(3_600_000).default(60_000),
  })
  .strict()
  .refine((s) => s.degradedMaxTailed <= s.maxTailed, { message: 'degradedMaxTailed exceeds maxTailed' });

export type SolanaSettings = z.infer<typeof solanaSettingsSchema>;

export const defaultSolanaSettings: SolanaSettings = {
  pollMs: 1_000,
  maxTailed: 500,
  degradedAfter: 3,
  degradedMaxTailed: 50,
  swapPage: 100,
  swapPages: 3,
  swapConcurrency: 4,
  swapAttempts: 6,
  swapRetryMs: 1_000,
  depthMaxArrays: 64,
  depthRefreshMs: 60_000,
};
