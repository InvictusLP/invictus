import type { InvictusEnv } from '@invictus/contracts/internal';
import { attended, type LivePort, trim } from '@invictus/data';
import { type DB, readUncoveredPools, type UncoveredPool } from '@invictus/db';
import { base58 } from '@invictus/protocols';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../../queues.ts';

const LEVELS = ['hot', 'warm', 'cooling'] as const;

type AttentionTrimSettings = Readonly<{ tick_ms: number; batch: number }>;
type AttentionTrimReport = Readonly<{ attended: number; enqueued: number }>;

/** The identity a `pool-history` job names its pool by. */
const identityOf = (pool: UncoveredPool) => ({
  chain: pool.caip2,
  protocol: pool.protocol,
  variant: pool.variant,
  deployment: pool.deployment,
  poolKey:
    pool.pool_model === 'account'
      ? { kind: 'account' as const, value: base58(Buffer.from(pool.pool_ref, 'hex')) }
      : { kind: pool.pool_model === 'contract' ? ('address' as const) : ('id' as const), value: `0x${pool.pool_ref}` },
});

export type AttentionTrimOptions = Readonly<{
  db: Kysely<DB>;
  live: LivePort;
  env: InvictusEnv;
  queues: Queues;
  /** The chains to trim, by CAIP-2 id, read when the schedule is made: every enabled chain, Solana included. */
  chains: () => Promise<readonly string[]>;
  settings: () => AttentionTrimSettings;
  now: () => number;
  onReport: (chain: string, report: AttentionTrimReport) => void;
}>;

/**
 * The `attention-trim` job, once per chain per tick: drops the expired members of every level, which bounds the sets to
 * the live ones, then walks the members left a page at a time and enqueues one `pool-history` job for each pool that
 * has no candle coverage. The job id is the pool's, so a pool asked for again while its job is kept is not queued twice.
 * It holds no lease: the trim and the enqueue are the same on every run, so two runs only repeat each other.
 */
export function createAttentionTrim(options: AttentionTrimOptions) {
  const { db, live, env, queues } = options;

  const handler: NonNullable<Handlers['attention-trim']> = async ({ chain }, { signal }) => {
    const now = options.now();
    await trim(live, env, chain, now);
    const { batch } = options.settings();
    const seen = new Set<string>();
    let enqueued = 0;
    for (const level of LEVELS)
      for (let offset = 0; ; offset += batch) {
        signal.throwIfAborted();
        const page = await attended(live, env, level, chain, now, offset, batch);
        const fresh = page.filter((pool) => !seen.has(pool));
        for (const pool of fresh) seen.add(pool);
        const uncovered = await readUncoveredPools(db, fresh);
        signal.throwIfAborted();
        await queues.enqueueMany(
          uncovered.map((pool) => ({ kind: 'pool-history', payload: { pool: identityOf(pool) } })),
        );
        enqueued += uncovered.length;
        if (page.length < batch) break;
      }
    options.onReport(chain, { attended: seen.size, enqueued });
  };

  return {
    handler,
    schedule: async () => {
      for (const chain of await options.chains())
        await queues.schedule('attention-trim', { chain, tick: 0 }, options.settings().tick_ms);
    },
  };
}
