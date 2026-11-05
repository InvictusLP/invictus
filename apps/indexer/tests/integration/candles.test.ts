import { formatRatio } from '@invictus/core';
import { foldSwaps } from '@invictus/data';
import { startCheckpoint } from '@invictus/db';
import { sqrtPriceToPrice } from '@invictus/protocols';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { revisionOf } from '../../src/engine/indexing/revision.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '1d'] as const;
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const DAY = 86_400;
const START = 1_800_000_000 - (1_800_000_000 % DAY);

function random(seed: number): () => number {
  // mulberry32: 32-bit integer arithmetic, so every output bit is well mixed.
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

describe('candles ingest', () => {
  let database: TestDatabase;
  const directory: PoolDirectory = new Map([
    [POOLS[0] as string, { poolId: '1', decimals0: 18, decimals1: 6 }],
    [POOLS[1] as string, { poolId: '2', decimals0: 6, decimals1: 18 }],
  ]);

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), refs);
    await startCheckpoint(database.indexer, key);
  }, 120_000);

  afterAll(async () => {
    await database.close();
  });

  it.each([1, 2, 3])(
    'equals a direct fold of the same swaps, whatever the batch split and order (seed %i)',
    async (seed) => {
      const next = random(seed);
      // 150 swaps over three days (so every interval closes and reopens), shuffled, then cut into uneven batches.
      const swaps = Array.from({ length: 150 }, (_, n) => {
        const pool = POOLS[next() % 2] as string;
        const timeSec = START + (next() % (3 * DAY));
        const sqrtPrice = Q96 + BigInt(next() % 1_000_000) * (Q96 / 1_000_000n);
        return swapAt(
          pool,
          timeSec,
          seed * 1000 + n,
          sqrtPrice,
          BigInt(1 + (next() % 1000)) * (next() % 2 === 0 ? 1n : -1n),
        );
      });
      for (let i = swaps.length - 1; i > 0; i--) {
        const j = next() % (i + 1);
        const held = swaps[i] as (typeof swaps)[number];
        swaps[i] = swaps[j] as (typeof swaps)[number];
        swaps[j] = held;
      }
      let expectRevision = BigInt(
        (await database.owner.selectFrom('network.checkpoints').select('revision').executeTakeFirstOrThrow()).revision,
      );
      for (let from = 0; from < swaps.length; ) {
        const size = 1 + (next() % 40);
        await flush({
          db: database.indexer,
          chainNo: CHAIN_NO,
          forkBound: 64,
          expect: expectRevision,
          tip: { block: BigInt(from + size), hash: Buffer.alloc(32, 1) },
          output: outputOf(swaps.slice(from, from + size)),
          directory,
        });
        expectRevision += 1n;
        from += size;
      }

      const stored = [
        ...(await database.owner.selectFrom('market.candles_ltf').selectAll().execute()),
        ...(await database.owner.selectFrom('market.candles_htf').selectAll().execute()),
      ];
      // Each seed reuses the pools; the rows below belong to every swap flushed so far, so the oracle takes them all.
      seen.push(...swaps);
      let expected = 0;
      for (const pool of POOLS) {
        const record = directory.get(pool) as { poolId: string; decimals0: number; decimals1: number };
        const direct = seen
          .filter((swap) => swap.pool === pool)
          .map((swap) => ({
            revision: revisionOf(swap.event.block, swap.event.logIndex),
            time: swap.event.timeMs / 1000,
            price: sqrtPriceToPrice(swap.sqrtPrice, record.decimals0, record.decimals1),
            amount0: swap.amount0 < 0n ? -swap.amount0 : swap.amount0,
            amount1: swap.amount1 < 0n ? -swap.amount1 : swap.amount1,
            usd: null,
          }));
        for (const interval of INTERVALS)
          for (const { time, candle } of foldSwaps(direct, interval)) {
            const row = stored.find(
              (r) =>
                String(r.pool_id) === record.poolId && r.resolution === interval && r.bucket.getTime() === time * 1000,
            );
            expect(row, `${pool} ${interval} ${time}`).toBeDefined();
            expect([row?.open, row?.high, row?.low, row?.close], `${pool} ${interval} ${time}`).toEqual(
              [candle.quote.open, candle.quote.high, candle.quote.low, candle.quote.close].map((p) =>
                formatRatio(p, 36, 'away-from-zero'),
              ),
            );
            expect([row?.volume0, row?.volume1, row?.trades]).toEqual([
              candle.volume0.toString(),
              candle.volume1.toString(),
              candle.trades,
            ]);
            expected += 1;
          }
      }
      expect(stored).toHaveLength(expected);
    },
    120_000,
  );
});

const seen: ReturnType<typeof swapAt>[] = [];
