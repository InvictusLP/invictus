import { z } from 'zod';

/** A fraction as decimal text that `parseRatio` reads and that is above zero: a zero threshold is always met. */
const fraction = z
  .string()
  .max(64)
  .regex(/^[0-9]+(?:\.[0-9]+)?$/)
  .refine((text) => /[1-9]/.test(text), { message: 'a threshold is above zero' });

/** The `system.settings` value `indexer.activity`; every field has a default below. */
export const activitySettingsSchema = z
  .object({
    /** Time constants of the fast and the slow swap rate, in seconds. */
    tauFastS: z.int().min(1).max(3600),
    tauSlowS: z.int().min(1).max(86_400),
    /** Swaps a minute at which a pool is busy, and at which it is active (below: slow). */
    busyPerMin: z.number().positive().max(10_000),
    activePerMin: z.number().positive().max(10_000),
    /** The fraction of price, as decimal text, that one swap moves to make a pool busy. */
    priceMove: fraction,
    /** The fraction of active liquidity, as decimal text, that one swap moves to make a pool busy. */
    liquidityMove: fraction,
    /** Trending: the fast rate is at least this many times the slow one. */
    trendingFactor: z.number().min(1).max(100),
    /** How long such a move keeps the pool busy. */
    busyForMs: z.int().min(1000).max(3_600_000),
    /** The longest a `delta` group waits after its pool's event, by the pool's class. */
    deltaWaitMs: z.strictObject({
      busy: z.int().min(1000).max(3_600_000),
      active: z.int().min(1000).max(3_600_000),
      slow: z.int().min(1000).max(3_600_000),
    }),
    /** Members in one script call that marks them due. */
    markBatch: z.int().min(1).max(5000),
  })
  .strict()
  .refine((value) => value.activePerMin <= value.busyPerMin, { message: 'activePerMin exceeds busyPerMin' })
  .refine((value) => value.tauFastS < value.tauSlowS, { message: 'tauFastS is not below tauSlowS' });

export type ActivitySettings = z.infer<typeof activitySettingsSchema>;

export const defaultActivitySettings: ActivitySettings = {
  tauFastS: 60,
  tauSlowS: 900,
  busyPerMin: 10,
  activePerMin: 1,
  priceMove: '0.005',
  liquidityMove: '0.1',
  trendingFactor: 5,
  busyForMs: 120_000,
  deltaWaitMs: { busy: 15_000, active: 15_000, slow: 120_000 },
  markBatch: 500,
};
