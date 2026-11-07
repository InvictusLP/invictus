import type { Range } from '@invictus/data';
import type { DB } from '@invictus/db';
import { uniswap } from '@invictus/protocols';
import { UnrecoverableError } from 'bullmq';
import { type Kysely, sql } from 'kysely';
import type { Handlers } from '../../queues.ts';
import { findPool } from '../pool.ts';
import { type ChainLogs, readTopicLogs } from './logs.ts';
import { planHistory } from './plan.ts';
import { replaySwaps } from './replay.ts';
import { storeHistory } from './write.ts';

const DAY = 86_400;

type HistorySettings = Readonly<{
  /** How many days before the indexer's coverage the pool's logs are replayed. */
  replay_days: number;
  /** How far back a provider's bars would be taken. */
  provider_days: number;
  /** Blocks one `eth_getLogs` covers. */
  blocks_per_read: number;
}>;

export type HistoryReport = Readonly<{
  /** The days replayed from the logs and the swaps they held. */
  days: number;
  swaps: number;
  skipped: number;
  /** Seconds of older days only a provider's bars could fill, which this job does not read yet. */
  providerSeconds: number;
  /** Why nothing was done, when nothing was. */
  idle?: 'not replayable' | 'no coverage yet' | 'nothing to fill';
}>;

const ranges = async (db: Kysely<DB>, poolId: string, source: string): Promise<Range[]> =>
  (
    await sql<{ from: string; to: string }>`
      SELECT extract(epoch FROM starts_at)::bigint::text AS "from", extract(epoch FROM ends_at)::bigint::text AS "to"
      FROM market.candle_coverage
      WHERE pool_id = ${poolId} AND resolution = '1m' AND source = ${source} ORDER BY starts_at`.execute(db)
  ).rows.map((row) => ({ from: Number(row.from), to: Number(row.to) }));

export type PoolHistoryOptions = Readonly<{
  db: Kysely<DB>;
  /** What reads one chain's logs, or nothing when the process has no endpoint for it. */
  chain: (chain: string) => ChainLogs | undefined;
  settings: () => HistorySettings;
  now: () => number;
  onReport: (report: HistoryReport) => void;
}>;

/**
 * The `pool-history` job: fills the whole days before the indexer's coverage of a pool from its logs, a day at a time
 * (so a day is held in memory once), each day written as the fold of its swaps and recorded as coverage. The plan is
 * made again from the stored coverage on each run, so a run that stopped halfway, or a second one, does only what is
 * left and writes the same rows. Uniswap v3 pools only for now; another variant is reported idle, not failed.
 */
export function createPoolHistory(options: PoolHistoryOptions) {
  const { db } = options;
  const handler: NonNullable<Handlers['pool-history']> = async ({ pool }, { signal }) => {
    const idle = (reason: NonNullable<HistoryReport['idle']>) =>
      options.onReport({ days: 0, swaps: 0, skipped: 0, providerSeconds: 0, idle: reason });
    if (pool.protocol !== 'uniswap' || pool.variant !== 'v3') return idle('not replayable');
    const found = await findPool(db, pool);
    if (!found) throw new UnrecoverableError('no stored pool has this identity');
    const { poolId, decimals0, decimals1 } = found;
    if (decimals0 === null || decimals1 === null) throw new Error('the decimals of the pool tokens are not known yet');

    const own = await ranges(db, poolId, 'indexer');
    const settings = options.settings();
    const plan = planHistory({
      ownStart: own[0]?.from,
      createdAt: found.createdAt ?? undefined,
      now: options.now(),
      replayDays: settings.replay_days,
      providerDays: settings.provider_days,
      held: { history: await ranges(db, poolId, 'history'), provider: await ranges(db, poolId, 'provider') },
    });
    const providerSeconds = plan.provider.reduce((sum, range) => sum + range.to - range.from, 0);
    if (own.length === 0) return idle('no coverage yet');
    if (plan.replay.length === 0) {
      options.onReport({ days: 0, swaps: 0, skipped: 0, providerSeconds, idle: 'nothing to fill' });
      return;
    }
    const chain = options.chain(pool.chain);
    if (!chain) throw new Error(`no endpoint for ${pool.chain}`);

    let days = 0;
    let swaps = 0;
    let skipped = 0;
    for (const range of plan.replay)
      for (let from = range.from; from < range.to; from += DAY) {
        // After a timeout a retry may start: the day in hand finishes, no further day is read. Days done stay covered.
        if (signal.aborted) throw new Error('the job was stopped before it filled every day');
        const logs = await readTopicLogs(chain, {
          address: pool.poolKey.value,
          topic0: uniswap.v3.topics.swap,
          from,
          to: from + DAY,
          blocksPerRead: settings.blocks_per_read,
        });
        const replayed = replaySwaps({ logs: logs.logs, timeOf: logs.timeOf, decimals0, decimals1 });
        await storeHistory({ db, poolId, from, to: from + DAY, swaps: replayed.swaps });
        days += 1;
        swaps += replayed.swaps.length;
        skipped += replayed.skipped;
      }
    options.onReport({ days, swaps, skipped, providerSeconds });
  };
  return { handler };
}
