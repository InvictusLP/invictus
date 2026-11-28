import type { PoolFee, PoolFeeTarget } from '@invictus/db';

/** One basis point in parts per billion. */
const PPB_PER_BPS = 100_000n;

export type PoolFeeSettings = Readonly<{
  /** Pools read per pass. */
  batch: number;
  /** A stored fee older than this is read again. */
  max_age_s: number;
}>;

export type PoolFeeDeps = Readonly<{
  chain: string;
  settings: PoolFeeSettings;
  now: () => number;
  /** Where the pass resumes; a pass that finds nothing starts over from the first pool. */
  cursor: string;
  next: (after: string, staleBefore: Date, limit: number) => Promise<PoolFeeTarget[]>;
  /** The fee of each pool in basis points, in the order given; undefined when its factory gave none. */
  read: (targets: readonly PoolFeeTarget[]) => Promise<readonly (bigint | undefined)[]>;
  write: (fees: readonly PoolFee[], observedAt: Date) => Promise<void>;
}>;

export type PoolFeeReport = Readonly<{
  chain: string;
  taken: number;
  stored: number;
  unreadable: number;
  cursor: string;
}>;

/**
 * One pass over a chain: takes the next pools whose fee is missing or stale, reads their fees from their factory in
 * one batched call and stores each that answered. A pool that did not answer keeps no fee (the quote then refuses) and
 * is tried again on the next cycle. O(batch) reads and one write per pass.
 */
export async function readPoolFeesOnce(deps: PoolFeeDeps): Promise<PoolFeeReport> {
  const { chain, settings } = deps;
  const at = deps.now();
  const targets = await deps.next(deps.cursor, new Date(at - settings.max_age_s * 1000), settings.batch);
  const answers = targets.length === 0 ? [] : await deps.read(targets);
  const fees = targets.flatMap((target, i): PoolFee[] => {
    const bps = answers[i];
    return bps === undefined ? [] : [{ poolId: target.pool_id, feePpb: (bps * PPB_PER_BPS).toString() }];
  });
  await deps.write(fees, new Date(at));
  return {
    chain,
    taken: targets.length,
    stored: fees.length,
    unreadable: targets.length - fees.length,
    cursor: targets.at(-1)?.pool_id ?? '0',
  };
}
