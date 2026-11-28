import type { CandleInterval } from '@invictus/contracts';
import { parseRatio } from '@invictus/core';
import {
  bucketStart,
  type Candle,
  foldSwaps,
  mergeCandles,
  revisionOf,
  swapCandleRecord,
  type TimedCandle,
} from '@invictus/data';
import type { DB, SwapRow } from '@invictus/db';
import { binPrice, reservePrice, sqrtPriceToPrice } from '@invictus/protocols';
import type { Insertable, Transaction } from 'kysely';

type Candles = DB['market.candles_ltf'];
const MINUTE = 60;
const FROM_MINUTES = ['5m', '15m', '30m', '1h'] as const;
const LENGTH: Record<'1m' | (typeof FROM_MINUTES)[number] | '1d', number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '1d': 86_400,
};

/**
 * What prices a pool's swaps: the decimals of its tokens, for a bin pool its step (`null` for the others), and whether
 * the pool is an oracle or stable-curve pool, which leaves no price behind and is priced by each swap's amounts.
 */
export type Decimals = Readonly<{ decimals0: number; decimals1: number; binStep?: number | null; byAmounts?: boolean }>;
type Key = string;
const keyOf = (pool: string, time: number): Key => `${pool}/${time}`;

/** A stored candle as a fold input. Its place in the order is its time, which is all a finer candle can say. */
function candleOfRow(
  row: { open: string; high: string; low: string; close: string; volume0: string; volume1: string; trades: number },
  time: number,
): Candle {
  const revision = BigInt(time);
  return {
    openRev: revision,
    closeRev: revision,
    quote: {
      open: parseRatio(row.open),
      high: parseRatio(row.high),
      low: parseRatio(row.low),
      close: parseRatio(row.close),
    },
    volume0: BigInt(row.volume0),
    volume1: BigInt(row.volume1),
    trades: row.trades,
    usd: null,
    usdCoverage: 'none',
  };
}

const joined = (candles: readonly TimedCandle[]): Candle =>
  candles.reduce<Candle | undefined>(
    (held, { candle }) => (held ? mergeCandles(held, candle) : candle),
    undefined,
  ) as Candle;

/**
 * A swap's price, from the root price of a tick pool, the reserves of a constant-product pool, the active bin of a
 * bin pool or the amounts of an oracle or stable-curve pool's swap; null for zero reserves or amounts. A swap with none of them is a defect.
 */
function priceOf(swap: SwapRow, { decimals0, decimals1, binStep, byAmounts }: Decimals) {
  if (byAmounts === true) {
    const amount0 = abs(BigInt(swap.amount0));
    const amount1 = abs(BigInt(swap.amount1));
    return amount0 === 0n || amount1 === 0n ? null : reservePrice(amount0, amount1, decimals0, decimals1);
  }
  if (swap.sqrt_price !== null) return sqrtPriceToPrice(BigInt(swap.sqrt_price), decimals0, decimals1);
  if (swap.reserve0 !== null && swap.reserve1 !== null) {
    const reserve0 = BigInt(swap.reserve0);
    const reserve1 = BigInt(swap.reserve1);
    if (reserve0 === 0n || reserve1 === 0n) return null;
    return reservePrice(reserve0, reserve1, decimals0, decimals1);
  }
  if (swap.active_bin_id !== null && binStep != null)
    return binPrice(swap.active_bin_id, binStep, decimals0, decimals1);
  throw new Error(`swap of pool ${swap.pool_id} at block ${swap.block_number} has no price`);
}

/**
 * The candle rows a batch changes, from the swaps it newly inserted. A minute is folded from every swap stored in it
 * (the batch's and earlier ones), so it equals a direct fold of the pool's swaps whatever order batches arrived in.
 * 5m, 15m, 30m and 1h are joined from the pool's 1m candles, and 1d from its 1h candles, with this batch's candles in
 * place of the stored ones; a candle only copies the open, close, high and low of the finer ones, so a joined candle
 * is the one a direct fold gives. Reads are three queries however many pools the batch touched; a bucket costs at
 * most 60 candles (1h) or 24 (1d). USD values are not computed here: those fields are absent, not zero.
 */
export async function candleRows(
  inserted: readonly SwapRow[],
  trx: Transaction<DB>,
  decimalsOf: (pool: string) => Decimals | undefined,
): Promise<Insertable<Candles>[]> {
  const known = inserted.filter((swap) => decimalsOf(String(swap.pool_id)) !== undefined);
  if (known.length === 0) return [];
  const pools = [...new Set(known.map((swap) => String(swap.pool_id)))];
  const seconds = (swap: SwapRow) => Math.floor(swap.block_time.getTime() / 1000);
  const affected = new Set(known.map((swap) => keyOf(String(swap.pool_id), bucketStart(seconds(swap), '1m'))));
  const times = known.map((swap) => bucketStart(seconds(swap), '1m'));
  const [first, last] = [Math.min(...times), Math.max(...times)];

  // Minutes: every stored swap of an affected minute, one query.
  const stored = await trx
    .selectFrom('market.swaps')
    .selectAll()
    .where('pool_id', 'in', pools)
    .where('block_time', '>=', new Date(first * 1000))
    .where('block_time', '<', new Date((last + MINUTE) * 1000))
    .execute();
  const byPool = new Map<string, NonNullable<ReturnType<typeof swapOf>>[]>();
  const swapOf = (swap: SwapRow) => {
    const scale = decimalsOf(String(swap.pool_id)) as Decimals;
    const price = priceOf(swap, scale);
    if (price === null) return null;
    return {
      revision: revisionOf(Number(swap.block_number), swap.event_index),
      time: seconds(swap),
      price,
      amount0: abs(BigInt(swap.amount0)),
      amount1: abs(BigInt(swap.amount1)),
      usd: null,
    };
  };
  for (const swap of stored) {
    if (!affected.has(keyOf(String(swap.pool_id), bucketStart(seconds(swap), '1m')))) continue;
    const list = byPool.get(String(swap.pool_id)) ?? [];
    const priced = swapOf(swap);
    if (priced === null) continue;
    list.push(priced);
    byPool.set(String(swap.pool_id), list);
  }
  const minutes = new Map<Key, Candle>();
  for (const [pool, swaps] of byPool)
    for (const { time, candle } of foldSwaps(swaps, '1m')) minutes.set(keyOf(pool, time), candle);

  const rows: Insertable<Candles>[] = [];
  const emit = (resolution: CandleInterval, map: ReadonlyMap<Key, Candle>) => {
    for (const [key, candle] of map) {
      const [pool, time] = key.split('/') as [string, string];
      rows.push(swapCandleRecord(pool, resolution, new Date(Number(time) * 1000), candle));
    }
  };
  emit('1m', minutes);

  /** Joins `finer` candles (this batch's over the stored ones of `from`) into the affected buckets of `interval`. */
  async function join(
    interval: Exclude<CandleInterval, '1s' | '5s' | '15s' | '30s' | '4h'>,
    from: '1m' | '1h',
    changed: ReadonlyMap<Key, Candle>,
  ): Promise<Map<Key, Candle>> {
    // The buckets of every affected minute, also one whose minutes all emptied: its stored candle must be rebuilt from
    // what is left, or dropped by the caller.
    const buckets = new Set(
      [...affected].map((key) => {
        const [pool, time] = key.split('/') as [string, string];
        return keyOf(pool, bucketStart(Number(time), interval));
      }),
    );
    const starts = [...buckets].map((key) => Number(key.split('/')[1]));
    const [low, high] = [Math.min(...starts), Math.max(...starts) + LENGTH[interval]];
    const held = await trx
      .selectFrom(from === '1m' ? 'market.candles_ltf' : 'market.candles_htf')
      .selectAll()
      .where('pool_id', 'in', pools)
      .where('resolution', '=', from)
      .where('basis', '=', 'swap') // a provider's bar has no volume to join
      .where('bucket', '>=', new Date(low * 1000))
      .where('bucket', '<', new Date(high * 1000))
      .execute();
    const finer = new Map<Key, Candle>();
    for (const row of held) {
      const { volume0, volume1, trades } = row;
      if (volume0 === null || volume1 === null || trades === null) continue; // a provider bar, filtered above
      const time = row.bucket.getTime() / 1000;
      finer.set(keyOf(String(row.pool_id), time), candleOfRow({ ...row, volume0, volume1, trades }, time));
    }
    // Stored candles carry no revisions, only their time; this batch's are put on the same footing before they meet.
    for (const [key, candle] of changed) {
      const time = BigInt(key.split('/')[1] as string);
      finer.set(key, { ...candle, openRev: time, closeRev: time });
    }
    const grouped = new Map<Key, TimedCandle[]>();
    for (const [key, candle] of finer) {
      const [pool, time] = key.split('/') as [string, string];
      const bucket = keyOf(pool, bucketStart(Number(time), interval));
      if (!buckets.has(bucket)) continue;
      const list = grouped.get(bucket) ?? [];
      list.push({ time: Number(time), candle });
      grouped.set(bucket, list);
    }
    return new Map([...grouped].map(([bucket, list]) => [bucket, joined(list.sort((a, b) => a.time - b.time))]));
  }

  let hours = new Map<Key, Candle>();
  for (const interval of FROM_MINUTES) {
    const joinedCandles = await join(interval, '1m', minutes);
    emit(interval, joinedCandles);
    if (interval === '1h') hours = joinedCandles;
  }
  emit('1d', await join('1d', '1h', hours));
  return rows;
}

const abs = (value: bigint): bigint => (value < 0n ? -value : value);
