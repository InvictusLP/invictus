import { type InvictusEnv, warmMarkerKey } from '@invictus/contracts/internal';
import { type LivePort, publishPoolDelta } from '@invictus/data';
import { type DB, readWarmPools, type WarmPool } from '@invictus/db';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../../queues.ts';

type WarmUpSettings = Readonly<{ tick_ms: number; batch: number; concurrency: number; max_pools: number }>;
type WarmUpReport = Readonly<{ refilled: boolean; pools: number; stored: number }>;

/** How long a refill may run before another process takes it up again: it is set at the start, so a crash expires it. */
const REFILLING_MS = 5 * 60_000;

/** The live fields a stored state holds, as text; a figure it lacks is absent, never zero. */
const fieldsOf = (pool: WarmPool): Record<string, string> => ({
  ...(pool.sqrt_price !== null && { sqrtPrice: pool.sqrt_price }),
  ...(pool.tick !== null && { tick: String(pool.tick) }),
  ...(pool.liquidity !== null && { liquidity: pool.liquidity }),
  ...(pool.fee_ppb !== null && { feePpb: pool.fee_ppb }),
});

export type WarmUpOptions = Readonly<{
  db: Kysely<DB>;
  live: LivePort;
  env: InvictusEnv;
  queues: Queues;
  settings: () => WarmUpSettings;
  onReport: (report: WarmUpReport) => void;
}>;

/**
 * The `warm-up` job. The marker key is set when the warm keys are complete, and a cache that lost its keys lost the
 * marker with them (a first start has none either): a missing marker means refill. The refill walks the pools' stored
 * state in pages and writes each pool's live fields under its stored revision, so a newer live write is never
 * replaced; the marker is first set to `refilling` with an expiry, and to `ready` after the last page, so a flush or a
 * crash in the middle leaves no marker and the next tick starts again. Reads of the api go to Postgres meanwhile.
 */
export function createWarmUp(options: WarmUpOptions) {
  const { db, live, env, queues } = options;
  const key = warmMarkerKey(env);

  const handler: NonNullable<Handlers['warm-up']> = async ({ tick }, { signal }) => {
    const { batch, concurrency, max_pools } = options.settings();
    if ((await live.command(['EXISTS', key])) === 1) return;
    // NX: one process refills at a time; the loser sees the marker on its next tick.
    if ((await live.command(['SET', key, `refilling:${tick}`, 'PX', String(REFILLING_MS), 'NX'])) !== 'OK') return;
    let pools = 0;
    let stored = 0;
    let after: string | undefined;
    while (pools < max_pools) {
      signal.throwIfAborted();
      const page = await readWarmPools(db, after, Math.min(batch, max_pools - pools));
      if (page.length === 0) break;
      for (let i = 0; i < page.length; i += concurrency) {
        const results = await Promise.all(
          page.slice(i, i + concurrency).map((pool) => {
            const fields = fieldsOf(pool);
            return Object.keys(fields).length === 0
              ? false
              : publishPoolDelta(live, env, pool.pool_id, { writer: 'event', rev: pool.revision, fields });
          }),
        );
        stored += results.filter(Boolean).length;
      }
      pools += page.length;
      after = (page.at(-1) as WarmPool).pool_id;
    }
    await live.command(['SET', key, 'ready']);
    options.onReport({ refilled: true, pools, stored });
  };

  return {
    handler,
    schedule: () => queues.schedule('warm-up', { tick: 0 }, options.settings().tick_ms),
  };
}
