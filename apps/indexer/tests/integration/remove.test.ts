import { CasError, getCheckpoint, startCheckpoint } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { removeSwaps } from '../../src/engine/store/remove.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const tip = { block: 1_000n, hash: Buffer.alloc(32, 1) };

describe('removeSwaps', () => {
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

  const candlesOf = async (pool: string) =>
    [
      ...(await database.owner.selectFrom('market.candles_ltf').selectAll().where('pool_id', '=', pool).execute()),
      ...(await database.owner.selectFrom('market.candles_htf').selectAll().where('pool_id', '=', pool).execute()),
    ]
      .map(({ pool_id: _pool, ...candle }) => JSON.stringify(candle))
      .sort();

  it('removes a swap the chain lacks, folds its candles again from the rest, and does nothing the second time', async () => {
    const good = (pool: string, n = 0) => [
      swapAt(pool, 1_800_000_030, 1 + n, Q96, 10n),
      swapAt(pool, 1_800_000_050, 2 + n, 2n * Q96, 20n),
    ];
    // Pool 1 also holds a swap in the same minute that moves the high and the close; pool 2 is the oracle without it.
    const extra = swapAt(POOLS[0] as string, 1_800_000_056, 3, 5n * Q96, 30n);
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 0n,
      tip,
      output: outputOf([...good(POOLS[0] as string), extra, ...good(POOLS[1] as string, 10)]),
      directory,
      forkBound: 64,
    });
    expect(await candlesOf('1')).not.toEqual(await candlesOf('2'));

    const events = [{ blockHash: extra.event.blockHash, logIndex: extra.event.logIndex, txHash: extra.event.txHash }];
    const input = {
      db: database.indexer,
      chainNo: CHAIN_NO,
      range: { from: BigInt(extra.event.block), to: BigInt(extra.event.block) },
      events,
      directory,
    };
    expect(await removeSwaps({ ...input, checkpoint: { revision: 1n, block: tip.block, hash: tip.hash } })).toEqual([
      '1',
    ]);

    expect(
      await database.owner.selectFrom('market.swaps').select('pool_id').where('pool_id', '=', '1').execute(),
    ).toHaveLength(2);
    expect(await candlesOf('1')).toEqual(await candlesOf('2'));
    const state = await database.owner
      .selectFrom('market.pool_state')
      .selectAll()
      .where('pool_id', '=', '1')
      .executeTakeFirst();
    expect(state?.sqrt_price).toBe((2n * Q96).toString());

    expect(await removeSwaps({ ...input, checkpoint: { revision: 2n, block: tip.block, hash: tip.hash } })).toEqual([]);
    expect(await candlesOf('1')).toEqual(await candlesOf('2'));
    expect((await getCheckpoint(database.indexer, key))?.cursor_block).toBe('1000');
  });

  it('fails when another writer moved the checkpoint', async () => {
    await expect(
      removeSwaps({
        db: database.indexer,
        chainNo: CHAIN_NO,
        checkpoint: { revision: 0n, block: tip.block, hash: tip.hash },
        range: { from: 0n, to: 1n },
        events: [],
        directory,
      }),
    ).rejects.toBeInstanceOf(CasError);
  });
});
