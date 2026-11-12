import { randomUUID } from 'node:crypto';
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
  ...(pool.active_bin_id !== null && { activeBinId: String(pool.active_bin_id) }),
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
 * Sets the marker to `next` only while it still holds `expected` (`ARGV[3]` is its expiry in ms, 0 for none): the
 * transition of an owned marker, atomic, so a flush or a takeover in between makes it fail and leaves the marker as the
 * other party made it.
 */
const SWAP_MARKER = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[3] == '0' then redis.call('SET', KEYS[1], ARGV[2]) else redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3]) end
return 1`;

/**
 * The `warm-up` job. The marker `{env}:warm:marker` is `ready` when the warm keys are complete, and a cache that lost
 * its keys lost the marker with them (a first start has none either): a missing marker means refill. The refill walks
 * the pools' stored state in pages and writes each pool's live fields under its stored revision, so a newer live write
 * is never replaced. While it runs the marker is `refilling:<owner>:<last pool id>` with an expiry; each page moves the
 * cursor, and each tick does at most `max_pools` pools and picks up from the cursor, so a long list is finished over
 * several ticks. Every change of the marker is a compare-and-set against the value this handler last wrote: if the
 * cache was flushed meanwhile (the marker is gone) or another process took the refill over, the change fails and the
 * handler stops, leaving no `ready` over keys that are not there. Only the last page sets `ready`.
 */
export function createWarmUp(options: WarmUpOptions) {
  const { db, live, env, queues } = options;
  const key = warmMarkerKey(env);
  const owner = randomUUID();
  const swap = async (expected: string, next: string, ttlMs: number) =>
    (await live.run(SWAP_MARKER, [key], [expected, next, String(ttlMs)])) === 1;

  const handler: NonNullable<Handlers['warm-up']> = async (_job, { signal }) => {
    const { batch, concurrency, max_pools } = options.settings();
    const seen = await live.command(['GET', key]);
    if (seen === 'ready') return;
    let held: string;
    let after: string | undefined;
    if (seen === null) {
      // NX: one process starts at a time; the loser sees the marker on its next tick.
      held = `refilling:${owner}:0`;
      if ((await live.command(['SET', key, held, 'PX', String(REFILLING_MS), 'NX'])) !== 'OK') return;
    } else {
      const match = typeof seen === 'string' ? /^refilling:[0-9a-f-]+:(\d+)$/.exec(seen) : null;
      if (!match) return;
      // An earlier tick of this process, or one whose refill expired: take it over from its cursor, if still unchanged.
      held = `refilling:${owner}:${match[1]}`;
      if (!(await swap(seen as string, held, REFILLING_MS))) return;
      after = match[1] === '0' ? undefined : match[1];
    }
    let pools = 0;
    let stored = 0;
    while (pools < max_pools) {
      signal.throwIfAborted();
      const limit = Math.min(batch, max_pools - pools);
      const page = await readWarmPools(db, after, limit);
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
      if (page.length < limit) {
        // The last page of the list: complete, if the marker is still ours.
        if (await swap(held, 'ready', 0)) options.onReport({ refilled: true, pools, stored });
        return;
      }
      after = (page.at(-1) as WarmPool).pool_id;
      const next = `refilling:${owner}:${after}`;
      if (!(await swap(held, next, REFILLING_MS))) return;
      held = next;
    }
    options.onReport({ refilled: false, pools, stored });
  };

  return {
    handler,
    schedule: () => queues.schedule('warm-up', { tick: 0 }, options.settings().tick_ms),
  };
}
