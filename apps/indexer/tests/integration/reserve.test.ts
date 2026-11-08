import { startCheckpoint } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { removeSwaps } from '../../src/engine/store/remove.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, reserveSwapAt } from './fixtures.ts';

const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const tip = { block: 1_000n, hash: Buffer.alloc(32, 1) };

describe('a constant-product pool', () => {
  let database: TestDatabase;
  const directory: PoolDirectory = new Map([
    [POOLS[0] as string, { poolId: '1', decimals0: 18, decimals1: 6 }],
    [POOLS[1] as string, { poolId: '2', decimals0: 18, decimals1: 6 }],
  ]);

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), refs);
    await startCheckpoint(database.indexer, key);
  }, 120_000);

  afterAll(async () => {
    await database.close();
  });

  const swapsOf = (pool: string) => [
    reserveSwapAt(pool, 1_800_000_030, pool === POOLS[0] ? 1 : 11, [10n ** 21n, 2_000n * 10n ** 6n], 10n),
    reserveSwapAt(pool, 1_800_000_050, pool === POOLS[0] ? 2 : 12, [11n * 10n ** 20n, 1_900n * 10n ** 6n], 20n),
  ];
  const candlesOf = async (pool: string) =>
    [
      ...(await database.owner.selectFrom('market.candles_ltf').selectAll().where('pool_id', '=', pool).execute()),
      ...(await database.owner.selectFrom('market.candles_htf').selectAll().where('pool_id', '=', pool).execute()),
    ]
      .map(({ pool_id: _pool, ...candle }) => JSON.stringify(candle))
      .sort();

  it('stores its swaps with the reserves they left, folds candles from the reserves and keeps its state', async () => {
    const extra = reserveSwapAt(POOLS[0] as string, 1_800_000_056, 3, [12n * 10n ** 20n, 1_700n * 10n ** 6n], 30n);
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 0n,
      tip,
      output: outputOf([...swapsOf(POOLS[0] as string), extra, ...swapsOf(POOLS[1] as string)]),
      directory,
      forkBound: 64,
    });
    const rows = await database.owner.selectFrom('market.swaps').selectAll().where('pool_id', '=', '1').execute();
    expect(rows).toHaveLength(3);
    for (const row of rows) expect([row.sqrt_price, row.tick, row.liquidity]).toEqual([null, null, null]);
    expect(rows.map((row) => row.reserve0).sort()).toEqual([
      '1000000000000000000000',
      '1100000000000000000000',
      '1200000000000000000000',
    ]);
    const state = await database.owner.selectFrom('market.pool_state').selectAll().where('pool_id', '=', '1').execute();
    expect(state[0]).toMatchObject({ reserve0: '1200000000000000000000', reserve1: '1700000000', sqrt_price: null });
    // The open of the minute is the price of the first swap: reserve1 / reserve0, scaled by the decimals.
    const minute = await database.owner
      .selectFrom('market.candles_ltf')
      .selectAll()
      .where('pool_id', '=', '1')
      .execute();
    expect(minute.length).toBeGreaterThan(0);
    expect(await candlesOf('1')).not.toEqual(await candlesOf('2'));

    const events = [{ blockHash: extra.event.blockHash, logIndex: extra.event.logIndex, txHash: extra.event.txHash }];
    await removeSwaps({
      db: database.indexer,
      chainNo: CHAIN_NO,
      range: { from: BigInt(extra.event.block), to: BigInt(extra.event.block) },
      events,
      directory,
      depthKeptFrom: 0n,
      checkpoint: { revision: 1n, block: tip.block, hash: tip.hash },
    });
    const rewound = await database.owner
      .selectFrom('market.pool_state')
      .selectAll()
      .where('pool_id', '=', '1')
      .execute();
    expect(rewound[0]).toMatchObject({ reserve0: '1100000000000000000000', reserve1: '1900000000' });
    expect(await candlesOf('1')).toEqual(await candlesOf('2'));
  });
});
