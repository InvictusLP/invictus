import { z } from 'zod';

/** The `system.settings` value `indexer.follow`; every field has a default below. */
export const followSettingsSchema = z
  .object({
    /** Blocks the follower stays behind the head it read. */
    margin: z.int().min(0).max(64),
    /** The span grows by this much after a read that needed no split. */
    spanStep: z.int().min(1).max(100),
    /** Header reads in flight at once. */
    headerConcurrency: z.int().min(1).max(32),
    /** Block-hash reads in flight at once when a cut range is re-read. */
    rereadConcurrency: z.int().min(1).max(32),
  })
  .strict();

export type FollowSettings = z.infer<typeof followSettingsSchema>;

export const defaultFollowSettings: FollowSettings = {
  margin: 0,
  spanStep: 10,
  headerConcurrency: 8,
  rereadConcurrency: 8,
};
