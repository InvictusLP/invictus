import { CANDLE_INTERVALS, SWAP_LIMIT } from '@invictus/contracts';
import { candleKey, type InvictusEnv, type LiveSwap, poolKey, topicChannel } from '@invictus/contracts/internal';
import { type LivePort, padRevision, rollbackSwaps, type SwapStreamBounds } from '@invictus/data';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { BatchOutput } from '../indexing/context.ts';
import type { PoolDirectory } from '../store/flush.ts';
import { type LivePool, publishLive, type StoredCandle } from './swaps.ts';
import { publishWarm } from './warm.ts';

type StateRow = {
  pool_id: string;
  revision: string;
  block: string;
  time_ms: string;
  sqrt_price: string | null;
  tick: number | null;
  active_bin_id: number | null;
  liquidity: string | null;
  reserve0: string | null;
  reserve1: string | null;
  fee_ppb: string | null;
};
type SwapRow = {
  pool_id: string;
  block: string;
  log_index: number;
  time: string;
  amount0: string;
  amount1: string;
  tx_hash: Buffer;
  sender: Buffer | null;
};
type CandleRow = {
  pool_id: string;
  resolution: string;
  bucket: Date;
  open: string;
  high: string;
  low: string;
  close: string;
  volume0: string;
  volume1: string;
  trades: number;
};

const bigintOf = (value: string | null): bigint | null => (value === null ? null : BigInt(value));
const hex = (bytes: Buffer) => `0x${bytes.toString('hex')}`;

/**
 * Brings Redis in line with what Postgres committed, for the pools that changed in the last `window` blocks up to
 * `tip`, plus durable rollback invalidations regardless of age or directory membership: the post-commit publish of a batch, or the cleanup of a rollback, may have failed after the checkpoint moved
 * and is not repeated by following the chain. Orphaned live data (a warm revision, candles or swaps above what is
 * committed) is dropped, then the committed fields, swaps (the newest `SWAP_LIMIT` per pool) and newest candles are
 * published again. Every write is revision- or id-guarded, so running it twice changes nothing. Returns the pools it
 * covered.
 */
export async function reconcileLive(input: {
  db: Kysely<DB>;
  port: LivePort;
  env: InvictusEnv;
  chainNo: number;
  directory: PoolDirectory;
  tip: bigint;
  window: number;
  bounds: SwapStreamBounds;
  concurrency: number;
}): Promise<number> {
  const { db, port, env, chainNo, directory, tip, window, bounds, concurrency } = input;
  const keyOf = new Map([...directory].map(([key, record]) => [record.poolId, key]));
  const pending = await db
    .selectFrom('market.pool_invalidations')
    .selectAll()
    .where('chain_no', '=', chainNo)
    .execute();
  for (const row of pending) {
    await port.command([
      'DEL',
      poolKey(env, row.pool_id),
      ...CANDLE_INTERVALS.map((interval) => candleKey(env, row.pool_id, interval)),
    ]);
    await rollbackSwaps(port, env, row.pool_id, Number(row.block_number), bounds);
  }
  if (keyOf.size === 0 && pending.length === 0) return 0;
  const ids = [...keyOf.keys()];
  const from = (tip > BigInt(window) ? tip - BigInt(window) : 0n).toString();

  const states = (
    await sql<StateRow>`
      SELECT pool_id::text AS pool_id, revision::text AS revision, block_number::text AS block,
        (extract(epoch FROM block_time) * 1000)::bigint::text AS time_ms, sqrt_price::text AS sqrt_price, tick,
        active_bin_id,
        liquidity::text AS liquidity, reserve0::text AS reserve0, reserve1::text AS reserve1,
        fee_ppb::text AS fee_ppb
      FROM market.pool_state
      WHERE pool_id = ANY(${ids}::bigint[]) AND (block_number > ${from}::bigint
        OR pool_id = ANY(${pending.map((row) => row.pool_id)}::bigint[]))`.execute(db)
  ).rows;

  const pools = states.map((row) => row.pool_id);

  // Pending pools were already cleaned at their recorded fork point.
  const invalidated = new Set(pending.map((row) => row.pool_id));
  // Live data above the committed revision belongs to blocks a rollback removed.
  for (const state of states) {
    if (invalidated.has(state.pool_id)) continue;
    const held = (await port.command(['HGET', poolKey(env, state.pool_id), 'rev'])) as string | null;
    const stale = held !== null && held > padRevision(BigInt(state.revision));
    await port.command([
      'DEL',
      ...(stale ? [poolKey(env, state.pool_id)] : []),
      ...CANDLE_INTERVALS.map((interval) => candleKey(env, state.pool_id, interval)),
    ]);
    await rollbackSwaps(port, env, state.pool_id, Number(tip), bounds);
  }

  const touched: BatchOutput['touched'] = new Map(
    states.map((row) => [
      keyOf.get(row.pool_id) as string,
      {
        draft: {
          sqrtPrice: bigintOf(row.sqrt_price),
          tick: row.tick,
          liquidity: bigintOf(row.liquidity),
          reserve0: bigintOf(row.reserve0),
          reserve1: bigintOf(row.reserve1),
          activeBinId: row.active_bin_id,
          binStep: null,
          feePpb: bigintOf(row.fee_ppb),
          extra: {},
        },
        revision: BigInt(row.revision),
        block: Number(row.block),
        timeMs: Number(row.time_ms),
      },
    ]),
  );
  await publishWarm(port, env, directory, touched, concurrency);

  const swaps = (
    await sql<SwapRow>`
      SELECT pool_id::text AS pool_id, block_number::text AS block, event_index AS log_index,
        extract(epoch FROM block_time)::bigint::text AS time, amount0::text AS amount0, amount1::text AS amount1,
        tx_hash, sender
      FROM (
        SELECT *, row_number() OVER (PARTITION BY pool_id ORDER BY block_number DESC, event_index DESC) AS place
        FROM market.swaps
        WHERE chain_no = ${chainNo} AND pool_id = ANY(${pools}::bigint[]) AND block_number > ${from}::bigint
      ) newest
      WHERE place <= ${SWAP_LIMIT}
      ORDER BY pool_id, block_number, event_index`.execute(db)
  ).rows;
  const candles = (
    await Promise.all(
      (['market.candles_ltf', 'market.candles_htf'] as const).map((table) =>
        sql<CandleRow>`
            SELECT DISTINCT ON (pool_id, resolution) pool_id::text AS pool_id, resolution, bucket, open::text AS open,
              high::text AS high, low::text AS low, close::text AS close, volume0::text AS volume0,
              volume1::text AS volume1, trades
            FROM ${sql.table(table)}
            WHERE pool_id = ANY(${pools}::bigint[]) AND basis = 'swap'
            ORDER BY pool_id, resolution, bucket DESC`.execute(db),
      ),
    )
  ).flatMap(({ rows }) => rows);

  const live = new Map<string, { swaps: LiveSwap[]; candles: StoredCandle[] }>(
    pools.map((pool) => [pool, { swaps: [], candles: [] }]),
  );
  for (const row of swaps)
    live.get(row.pool_id)?.swaps.push({
      id: `${row.block}-${row.log_index}`,
      time: Number(row.time),
      amount0: row.amount0,
      amount1: row.amount1,
      txHash: hex(row.tx_hash),
      sender: row.sender?.length === 20 ? hex(row.sender) : null,
    });
  for (const row of candles) live.get(row.pool_id)?.candles.push(row);
  const revisions = new Map(states.map((row) => [row.pool_id, BigInt(row.revision)]));
  const all: LivePool[] = [...live].map(([poolId, held]) => ({ poolId, revision: revisions.get(poolId), ...held }));
  await publishLive(port, env, all, bounds, concurrency, true);
  // Reset even when an earlier attempt already trimmed the stream, or there were only orphaned candles.
  // Keep the durable work until cleanup, republication and notification have all succeeded.
  for (const row of pending) {
    await port.command(['PUBLISH', topicChannel(env, `pool/${row.pool_id}`), '{"writer":"reset"}']);
    await db
      .deleteFrom('market.pool_invalidations')
      .where('chain_no', '=', chainNo)
      .where('pool_id', '=', row.pool_id)
      .where('block_number', '=', row.block_number)
      .execute();
  }
  return new Set([...pools, ...pending.map((row) => row.pool_id)]).size;
}
