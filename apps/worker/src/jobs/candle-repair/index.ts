import { revisionOf } from '@invictus/data';
import { type DB, lockPoolCandles, upsertCandles } from '@invictus/db';
import { sqrtPriceToPrice } from '@invictus/protocols';
import { UnrecoverableError } from 'bullmq';
import { type Kysely, sql } from 'kysely';
import { DeferJob, type Handlers, type Payload } from '../../queues.ts';
import { LOWER, swapCandleRows } from '../swap-candles.ts';

const DAY = 86_400;

export type RepairSettings = Readonly<{
  /** How many days of swaps the database keeps. */
  swap_days: number;
  /** How many days the lower resolutions are kept (`candles_ltf`). */
  lower_days: number;
  /** How far behind the chain's head the indexer's cursor may be for a repair to run. */
  indexer_lag_blocks: number;
  /** Seconds the chain's head must be past the end of a range: the time the indexer's audit takes to settle it. */
  settle_s: number;
  /** How long a repair that must wait is put off before the readiness check runs again. */
  recheck_s: number;
  /** How long past `settle_s` a repair may keep waiting before it is given up. */
  max_wait_s: number;
}>;

export type RepairReport = Readonly<{
  swaps: number;
  /** Candle rows the range held before, and rows written for it. */
  removed: number;
  written: number;
}>;

type Pool = Payload<'candle-repair'>['pool'];

/** The pool's id and its tokens' decimals, or undefined when no stored pool has the identity. */
async function findPool(db: Kysely<DB>, pool: Pool) {
  if (!/^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(pool.poolKey.value))
    throw new UnrecoverableError('only a pool addressed by hex bytes can be repaired');
  const { rows } = await sql<{ pool_id: string; chain_no: number; decimals0: number | null; decimals1: number | null }>`
    SELECT p.pool_id::text AS pool_id, p.chain_no, t0.decimals AS decimals0, t1.decimals AS decimals1
    FROM market.pools p
    JOIN network.chains ch ON ch.chain_no = p.chain_no
    JOIN dex.deployments d ON d.deployment_id = p.deployment_id
    JOIN dex.variants v ON v.variant_id = p.variant_id
    JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    WHERE ch.caip2 = ${pool.chain} AND pr.slug = ${pool.protocol} AND v.slug = ${pool.variant}
      AND d.slug = ${pool.deployment} AND p.pool_ref = ${Buffer.from(pool.poolKey.value.slice(2), 'hex')}`.execute(db);
  return rows[0];
}

const abs = (value: bigint): bigint => (value < 0n ? -value : value);

/**
 * Rebuilds a pool's candles over whole days from the swaps the database keeps, replacing only that range: every stored
 * candle of the range goes and the fold of the range's swaps is written, in one transaction. Each resolution is folded
 * from the swaps directly, which equals the indexer's joins of finer candles, so a repaired range is the one the
 * indexer would have written. It can run twice, and beside the indexer, which refolds a bucket from every stored swap.
 * A range that holds history or provider candles is refused: they have no stored swaps to refold. USD values are not
 * recomputed: those fields stay absent, as in the ingest. A range past the swaps still kept would
 * fold to partial candles, and one that reaches the current UTC day would race the indexer's own writes there, so
 * both fail without a retry. While the chain's head is not past the range's end or the indexer's cursor is far behind
 * that head (it is catching up through the range), the job is deferred without spending an attempt, up to `max_wait_s`
 * past the settle time: it must not delete candles the indexer is about to write.
 */
export async function repairCandles(options: {
  db: Kysely<DB>;
  pool: Pool;
  from: number;
  to: number;
  settings: RepairSettings;
  now: number;
}): Promise<RepairReport> {
  const { db, pool, from, to, settings, now } = options;
  if (from < Math.ceil((now - settings.swap_days * DAY) / DAY) * DAY)
    throw new UnrecoverableError('the range reaches back past the swaps that are kept');
  // The indexer writes swaps and candles of the current day in transactions of its own: a repair that deleted candles
  // while it committed one would drop that swap's candle.
  if (to > Math.floor(now / DAY) * DAY)
    throw new UnrecoverableError('the range reaches the day the indexer is writing');
  const found = await findPool(db, pool);
  if (!found) throw new UnrecoverableError('no stored pool has this identity');
  const { pool_id: poolId, chain_no: chainNo, decimals0, decimals1 } = found;
  if (decimals0 === null || decimals1 === null) throw new Error('the decimals of the pool tokens are not known yet');
  // The indexer commits a swap and its candles in one transaction of its own. A repair may delete candles only where it
  // has finished: when the chain's head is `settle_s` past the end of the range (the audit re-checks a flushed range
  // within that time and may insert a missed swap, which a repair reading before and deleting after would drop) and the
  // indexer's cursor is within
  // `indexer_lag_blocks` of that head (it is following, not catching up through the range). Until then the job is put
  // off.
  const { rows: progress } = await sql<{ lag: string; head_time: string }>`
    SELECT (h.latest_block - c.cursor_block)::text AS lag, extract(epoch FROM h.latest_time)::bigint::text AS head_time
    FROM network.heads h
    JOIN network.checkpoints c ON c.chain_no = h.chain_no AND c.dataset = 'swaps' AND c.scope = ''
    WHERE h.chain_no = ${chainNo} AND h.latest_time IS NOT NULL`.execute(db);
  const head = progress[0];
  if (!head || Number(head.head_time) < to + settings.settle_s || Number(head.lag) > settings.indexer_lag_blocks) {
    if (now > to + settings.settle_s + settings.max_wait_s)
      throw new UnrecoverableError('the indexer did not catch up past the range in time');
    throw new DeferJob(settings.recheck_s * 1000, 'the indexer has not caught up past the range yet');
  }
  const start = new Date(from * 1000);
  const end = new Date(to * 1000);
  const lowerFrom = Math.max(from, Math.ceil((now - settings.lower_days * DAY) / DAY) * DAY);

  return db.transaction().execute(async (trx) => {
    // Held before the coverage is read: a history fill of the same pool commits first or waits for this repair.
    await lockPoolCandles(trx, poolId);
    // History and provider candles have no stored swaps behind them: a refold would delete them and write nothing.
    const { rows: foreign } = await sql`
      SELECT 1 FROM market.candle_coverage
      WHERE pool_id = ${poolId} AND source <> 'indexer' AND starts_at < ${end} AND ends_at > ${start} LIMIT 1`.execute(
      trx,
    );
    if (foreign.length > 0) throw new UnrecoverableError('the range holds candles that no stored swap backs');
    const stored = await trx
      .selectFrom('market.swaps')
      .select(['block_time', 'block_number', 'event_index', 'amount0', 'amount1', 'sqrt_price'])
      .where('pool_id', '=', poolId)
      .where('block_time', '>=', start)
      .where('block_time', '<', end)
      .execute();
    const swaps = stored.map((swap) => {
      if (swap.sqrt_price === null) throw new Error('a stored swap has no price');
      return {
        revision: revisionOf(Number(swap.block_number), swap.event_index),
        time: Math.floor(swap.block_time.getTime() / 1000),
        price: sqrtPriceToPrice(BigInt(swap.sqrt_price), decimals0, decimals1),
        amount0: abs(BigInt(swap.amount0)),
        amount1: abs(BigInt(swap.amount1)),
        usd: null,
      };
    });
    const rows = swapCandleRows(poolId, swaps, (resolution, time) => !LOWER.has(resolution) || time >= lowerFrom);
    const removedLower = await trx
      .deleteFrom('market.candles_ltf')
      .where('pool_id', '=', poolId)
      .where('bucket', '>=', start)
      .where('bucket', '<', end)
      .executeTakeFirst();
    const removedHigher = await trx
      .deleteFrom('market.candles_htf')
      .where('pool_id', '=', poolId)
      .where('bucket', '>=', start)
      .where('bucket', '<', end)
      .executeTakeFirst();
    await upsertCandles(trx, rows);
    return {
      swaps: swaps.length,
      removed: Number(removedLower.numDeletedRows + removedHigher.numDeletedRows),
      written: rows.length,
    };
  });
}

export type CandleRepairOptions = Readonly<{
  db: Kysely<DB>;
  settings: () => RepairSettings;
  now: () => number;
  onReport: (report: RepairReport) => void;
}>;

/** The `candle-repair` job: one range of one pool, asked for by whoever found a fix or an audit repair to make. */
export function createCandleRepair(options: CandleRepairOptions) {
  const handler: NonNullable<Handlers['candle-repair']> = async ({ pool, from, to }) => {
    options.onReport(
      await repairCandles({ db: options.db, pool, from, to, settings: options.settings(), now: options.now() }),
    );
  };
  return { handler };
}
