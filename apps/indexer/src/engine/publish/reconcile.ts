import { CANDLE_INTERVALS, SWAP_LIMIT } from '@invictus/contracts';
import {
  candleKey,
  type InvictusEnv,
  type LiveSwap,
  poolKey,
  swapStreamKey,
  topicChannel,
} from '@invictus/contracts/internal';
import { type LiveCall, type LivePort, padRevision, rollbackSwapsCall, type SwapStreamBounds } from '@invictus/data';
import { clearInvalidations, type DB, readInvalidations } from '@invictus/db';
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
 * `tip` and for every pool the chain still owes a repair (`market.pool_invalidations`, written in the transaction of a
 * rollback or an audit deletion, whatever the pool's age and even when the pool no longer exists): the post-commit
 * publish of a batch, or the cleanup of a rollback, may have failed after the checkpoint moved and is not repeated by
 * following the chain. Orphaned live data (a warm revision, candles or swaps above what is committed) is dropped, then
 * the committed fields, swaps (the newest `SWAP_LIMIT` per pool) and newest candles are published again; an owed pool
 * with a null block has its whole stream rebuilt. Every owed pool then gets a reset on its topic, and its debt is
 * cleared only after all of that succeeded, so a failure anywhere repeats the repair. The debt is read in one query and
 * Redis is written in pipelines, never a query or a round trip per pool. Every write is revision- or id-guarded, so
 * running it twice changes nothing. Returns the pools it covered.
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
  const owed = await readInvalidations(db, chainNo);
  const owing = new Map(owed.map((entry) => [entry.poolId, entry]));
  if (keyOf.size === 0 && owed.length === 0) return 0;
  const ids = [...keyOf.keys()];
  const owedIds = owed.map((entry) => entry.poolId);
  const from = (tip > BigInt(window) ? tip - BigInt(window) : 0n).toString();

  const states = (
    await sql<StateRow>`
      SELECT pool_id::text AS pool_id, revision::text AS revision, block_number::text AS block,
        (extract(epoch FROM block_time) * 1000)::bigint::text AS time_ms, sqrt_price::text AS sqrt_price, tick,
        active_bin_id,
        liquidity::text AS liquidity, reserve0::text AS reserve0, reserve1::text AS reserve1,
        fee_ppb::text AS fee_ppb
      FROM market.pool_state
      WHERE pool_id = ANY(${ids}::bigint[]) AND (block_number > ${from}::bigint OR pool_id = ANY(${owedIds}::bigint[]))`.execute(
      db,
    )
  ).rows;
  const pools = states.map((row) => row.pool_id);

  // Live data above the committed revision belongs to blocks a rollback removed; an owed pool is cleaned from its block.
  const held =
    pools.length === 0
      ? []
      : await port.pipeline(pools.map((pool) => ({ words: ['HGET', poolKey(env, pool), 'rev'] })));
  const cleanup: LiveCall[] = states.flatMap((state, i): LiveCall[] => {
    const debt = owing.get(state.pool_id);
    const rebuild = debt !== undefined && debt.block === null;
    const rev = held[i] as string | null;
    const stale = debt !== undefined || (rev !== null && rev > padRevision(BigInt(state.revision)));
    return [
      {
        words: [
          'DEL',
          ...(stale ? [poolKey(env, state.pool_id)] : []),
          ...(rebuild ? [swapStreamKey(env, state.pool_id)] : []),
          ...CANDLE_INTERVALS.map((interval) => candleKey(env, state.pool_id, interval)),
        ],
      },
      ...(rebuild ? [] : [rollbackSwapsCall(env, state.pool_id, Number(debt?.block ?? tip), bounds)]),
    ];
  });
  // An owed pool without state (deleted, or never followed here) has nothing to publish again: its keys just go.
  for (const debt of owed)
    if (!pools.includes(debt.poolId))
      cleanup.push({
        words: [
          'DEL',
          poolKey(env, debt.poolId),
          swapStreamKey(env, debt.poolId),
          ...CANDLE_INTERVALS.map((interval) => candleKey(env, debt.poolId, interval)),
        ],
      });
  await port.pipeline(cleanup);
  /** Watchers read the pool again, then the debt is cleared as it was read: one that grew meanwhile stays. */
  const settle = async () => {
    await port.pipeline(
      owed.map((debt) => ({ words: ['PUBLISH', topicChannel(env, `pool/${debt.poolId}`), '{"writer":"reset"}'] })),
    );
    await clearInvalidations(db, chainNo, owed);
  };
  if (states.length === 0) {
    await settle();
    return owed.length;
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
        WHERE chain_no = ${chainNo} AND pool_id = ANY(${pools}::bigint[])
          AND (block_number > ${from}::bigint OR pool_id = ANY(${owedIds}::bigint[]))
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
  await settle();
  return new Set([...pools, ...owedIds]).size;
}
