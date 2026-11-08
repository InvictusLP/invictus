import { startCheckpoint } from '@invictus/db';
import { binPrice } from '@invictus/protocols';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { removeSwaps } from '../../src/engine/store/remove.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { binSwapAt, outputOf, POOLS } from './fixtures.ts';

const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const tip = { block: 1_000n, hash: Buffer.alloc(32, 1) };
const STEP = 25;
const POOL = POOLS[0] as string;

describe('a bin pool', () => {
  let database: TestDatabase;
  const directory: PoolDirectory = new Map([[POOL, { poolId: '1', decimals0: 18, decimals1: 6, binStep: STEP }]]);

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), refs);
    await startCheckpoint(database.indexer, key);
  }, 120_000);

  afterAll(async () => {
    await database.close();
  });

  it('stores the active bin of each swap, prices its candles from the bin and rewinds to the swap before', async () => {
    const first = binSwapAt(POOL, 1_800_000_030, 1, 8_388_700, STEP, 10n);
    const second = binSwapAt(POOL, 1_800_000_050, 2, 8_388_705, STEP, 20n);
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 0n,
      tip,
      output: outputOf([first, second]),
      directory,
      forkBound: 64,
    });
    const rows = await database.owner.selectFrom('market.swaps').selectAll().where('pool_id', '=', '1').execute();
    expect(rows.map((row) => row.active_bin_id).sort()).toEqual([8_388_700, 8_388_705]);
    for (const row of rows)
      expect([row.sqrt_price, row.tick, row.liquidity, row.reserve0]).toEqual([null, null, null, null]);
    const state = await database.owner.selectFrom('market.pool_state').selectAll().where('pool_id', '=', '1').execute();
    expect(state[0]).toMatchObject({ active_bin_id: 8_388_705, sqrt_price: null, reserve0: null });
    // The minute opens at the first swap's bin price, whole token1 per whole token0.
    const price = binPrice(8_388_700, STEP, 18, 6);
    const candle = await database.owner
      .selectFrom('market.candles_ltf')
      .selectAll()
      .where('pool_id', '=', '1')
      .where('resolution', '=', '1m')
      .executeTakeFirstOrThrow();
    expect(BigInt(candle.open.split('.')[0] as string)).toBe(price.numerator / price.denominator);

    await removeSwaps({
      db: database.indexer,
      chainNo: CHAIN_NO,
      range: { from: BigInt(second.event.block), to: BigInt(second.event.block) },
      events: [{ blockHash: second.event.blockHash, logIndex: second.event.logIndex, txHash: second.event.txHash }],
      directory,
      depthKeptFrom: 0n,
      checkpoint: { revision: 1n, block: tip.block, hash: tip.hash },
    });
    const rewound = await database.owner
      .selectFrom('market.pool_state')
      .selectAll()
      .where('pool_id', '=', '1')
      .execute();
    expect(rewound[0]).toMatchObject({ active_bin_id: 8_388_700 });
  });
});
