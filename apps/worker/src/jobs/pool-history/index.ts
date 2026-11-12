import type { Range } from '@invictus/data';
import type { DB } from '@invictus/db';
import { uniswap } from '@invictus/protocols';
import { UnrecoverableError } from 'bullmq';
import { type Kysely, sql } from 'kysely';
import type { Handlers } from '../../queues.ts';
import { findPool } from '../pool.ts';
import { type ChainLogs, readTopicLogs } from './logs.ts';
import { planHistory } from './plan.ts';
import { type BarsSource, fillFromProvider, type ProviderBarsDeps, type ProviderBarsReport } from './provider-bars.ts';
import { replaySwaps } from './replay.ts';
import { storeHistory } from './write.ts';

const DAY = 86_400;

type HistorySettings = Readonly<{
  /** How many days before the indexer's coverage the pool's logs are replayed. */
  replay_days: number;
  /** How far back a provider's bars are taken. */
  provider_days: number;
  provider_chunk_days: number;
  /** Blocks one `eth_getLogs` covers. */
  blocks_per_read: number;
}>;

export type HistoryReport = Readonly<{
  /** The days replayed from the logs and the swaps they held. */
  days: number;
  swaps: number;
  skipped: number;
  /** Seconds of older days only a provider's bars could fill, as planned before this run. */
  providerSeconds: number;
  /** Seconds of those the run stored from the provider's bars, and why it stopped before the rest. */
  providerFilled: number;
  providerStopped?: ProviderBarsReport['stopped'];
  /** Why nothing was done, when nothing was. */
  idle?: 'not replayable' | 'no coverage yet' | 'nothing to fill';
}>;

const ranges = async (db: Kysely<DB>, poolId: string, source: string, resolution: string): Promise<Range[]> =>
  (
    await sql<{ from: string; to: string }>`
      SELECT extract(epoch FROM starts_at)::bigint::text AS "from", extract(epoch FROM ends_at)::bigint::text AS "to"
      FROM market.candle_coverage
      WHERE pool_id = ${poolId} AND resolution = ${resolution} AND source = ${source} ORDER BY starts_at`.execute(db)
  ).rows.map((row) => ({ from: Number(row.from), to: Number(row.to) }));

export type PoolHistoryOptions = Readonly<{
  db: Kysely<DB>;
  /** What reads one chain's logs, or nothing when the process has no endpoint for it. */
  chain: (chain: string) => ChainLogs | undefined;
  settings: () => HistorySettings;
  /**
   * What reads a provider's bars of a pool (`token0` and `token1` are the pool's own, in its order), within a budget.
   * Without it the days older than the replay window are left.
   */
  provider?:
    | Readonly<{
        bars: (pool: { chain: string; pool: string; token0: string; token1: string }) => BarsSource;
        budget: ProviderBarsDeps['budget'];
      }>
    | undefined;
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
      options.onReport({ days: 0, swaps: 0, skipped: 0, providerSeconds: 0, providerFilled: 0, idle: reason });
    if (pool.protocol !== 'uniswap' || pool.variant !== 'v3') return idle('not replayable');
    const found = await findPool(db, pool);
    if (!found) throw new UnrecoverableError('no stored pool has this identity');
    const { poolId, decimals0, decimals1 } = found;
    if (decimals0 === null || decimals1 === null) throw new Error('the decimals of the pool tokens are not known yet');

    const own = await ranges(db, poolId, 'indexer', '1m');
    const settings = options.settings();
    const plan = planHistory({
      ownStart: own[0]?.from,
      createdAt: found.createdAt ?? undefined,
      now: options.now(),
      replayDays: settings.replay_days,
      providerDays: settings.provider_days,
      held: {
        history: await ranges(db, poolId, 'history', '1m'),
        provider: await ranges(db, poolId, 'provider', '1d'),
      },
    });
    const providerSeconds = plan.provider.reduce((sum, range) => sum + range.to - range.from, 0);
    if (own.length === 0) return idle('no coverage yet');
    const { provider } = options;
    const fromProvider = provider !== undefined && plan.provider.length > 0;
    if (plan.replay.length === 0 && !fromProvider) {
      options.onReport({ days: 0, swaps: 0, skipped: 0, providerSeconds, providerFilled: 0, idle: 'nothing to fill' });
      return;
    }
    let days = 0;
    let swaps = 0;
    let skipped = 0;
    if (plan.replay.length > 0) {
      const chain = options.chain(pool.chain);
      if (!chain) throw new Error(`no endpoint for ${pool.chain}`);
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
    }
    // The days older than the replay window, after it: the provider's bars never reach where the logs were replayed.
    const filled = fromProvider
      ? await fillFromProvider(
          {
            db,
            poolId,
            source: provider.bars({
              chain: pool.chain,
              pool: pool.poolKey.value,
              token0: `0x${found.token0}`,
              token1: `0x${found.token1}`,
            }),
            budget: provider.budget,
            chunkDays: settings.provider_chunk_days,
            signal,
          },
          plan.provider,
        )
      : { seconds: 0 };
    options.onReport({
      days,
      swaps,
      skipped,
      providerSeconds,
      providerFilled: filled.seconds,
      ...(filled.stopped && { providerStopped: filled.stopped }),
    });
  };
  return { handler };
}
