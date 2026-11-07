import { POOL_SORTS, type PoolSort } from '@invictus/contracts';
import { discoverKey, type InvictusEnv } from '@invictus/contracts/internal';
import { attended, type LivePort } from '@invictus/data';
import { type DB, type DiscoverFigures, readDiscoverFigures } from '@invictus/db';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../../queues.ts';
import { topK } from './top.ts';

type DiscoverSettings = Readonly<{ tick_ms: number; k: number; batch: number }>;
type DiscoverReport = Readonly<{ pools: number; written: number }>;

const TAB = 'all';
/** The timeframe the warm lists are kept over: the contract's default, which the list's first pages ask for. */
const TIMEFRAME = '1d';
/** A written list lives four passes, so one that fails leaves the last good page and not a stale one for long. */
const TTL_PASSES = 4;
const LEVELS = ['hot', 'warm'] as const;

export type DiscoverOptions = Readonly<{
  db: Kysely<DB>;
  live: LivePort;
  env: InvictusEnv;
  queues: Queues;
  chains: readonly string[];
  settings: () => DiscoverSettings;
  now: () => number;
  onReport: (chain: string, report: DiscoverReport) => void;
}>;

/**
 * The `discover` job, once per chain per tick: one pass over the pools holding the hot or warm level, `batch` at a
 * time, keeping the first `k` of each sort in a bounded heap (O(n log k)), then one key per sort holding the pool ids
 * and the stamp of the pass. A pool without a figure is not on that sort's list. The api reads the key for the first
 * page and falls back to its own query when the key is missing or old.
 */
export function createDiscover(options: DiscoverOptions) {
  const { db, live, env, queues } = options;

  const handler: NonNullable<Handlers['discover']> = async ({ chain }, { signal }) => {
    const { k, batch, tick_ms } = options.settings();
    const now = options.now();
    const heaps = new Map(POOL_SORTS.map((sort) => [sort, topK(k)] as const));
    const seen = new Set<string>();
    for (const level of LEVELS)
      for (let offset = 0; ; offset += batch) {
        signal.throwIfAborted();
        const page = await attended(live, env, level, chain, now, offset, batch);
        const fresh = page.filter((pool) => !seen.has(pool));
        for (const pool of fresh) seen.add(pool);
        for (const figures of await readDiscoverFigures(db, fresh, TIMEFRAME))
          for (const [sort, heap] of heaps) {
            const value = figures[sort as keyof DiscoverFigures] as string | null;
            if (value !== null) heap.offer({ value, id: figures.pool_id });
          }
        if (page.length < batch) break;
      }
    const stamp = Math.floor(now / 1000);
    let written = 0;
    for (const [sort, heap] of heaps) {
      const poolIds = heap.result().map((item) => item.id);
      await live.command([
        'SET',
        discoverKey(env, chain, TAB, sort satisfies PoolSort),
        JSON.stringify({ stamp, poolIds }),
        'PX',
        String(tick_ms * TTL_PASSES),
      ]);
      written++;
    }
    options.onReport(chain, { pools: seen.size, written });
  };

  return {
    handler,
    schedule: async () => {
      for (const chain of options.chains)
        await queues.schedule('discover', { chain, tick: 0 }, options.settings().tick_ms);
    },
  };
}
