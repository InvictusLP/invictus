import { CasError, getCheckpoint, startCheckpoint } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const tip = { block: 100n, hash: Buffer.alloc(32, 1) };

describe('flush', () => {
  let database: TestDatabase;
  let directory: PoolDirectory;

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), refs);
    directory = new Map([[POOLS[0] as string, { poolId: '1', decimals0: 18, decimals1: 6 }]]);
    await startCheckpoint(database.indexer, key);
  }, 120_000);

  afterAll(async () => {
    await database.close();
  });

  it('writes swaps, candles, the pool state and the outbox once, and refuses to write the same batch twice', async () => {
    const output = outputOf([
      swapAt(POOLS[0] as string, 1_800_000_030, 1, Q96, 10n),
      swapAt(POOLS[0] as string, 1_800_000_050, 2, 2n * Q96, 20n),
    ]);
    const first = await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 0n,
      tip,
      output,
      directory,
      forkBound: 64,
    });
    expect(first.swaps).toBe(2);
    expect(first.candles).toHaveLength(6);

    const count = async (table: 'market.swaps' | 'market.candles_ltf' | 'market.candles_htf' | 'system.outbox') =>
      (await database.owner.selectFrom(table).selectAll().execute()).length;
    expect(await count('market.swaps')).toBe(2);
    expect(await count('market.candles_ltf')).toBe(4);
    expect(await count('market.candles_htf')).toBe(2);
    expect(await count('system.outbox')).toBe(2);
    const state = await database.owner.selectFrom('market.pool_state').selectAll().execute();
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ pool_id: '1', sqrt_price: (2n * Q96).toString() });
    expect((await getCheckpoint(database.indexer, key))?.cursor_block).toBe('100');

    await expect(
      flush({ db: database.indexer, chainNo: CHAIN_NO, expect: 0n, tip, output, directory, forkBound: 64 }),
    ).rejects.toBeInstanceOf(CasError);
    expect(await count('market.swaps')).toBe(2);
    expect(await count('system.outbox')).toBe(2);
  });

  it('keeps registered reserve events and skips reserve events outside the directory', async () => {
    const swap = swapAt(POOLS[0] as string, 1_800_000_100, 3, Q96, 5n);
    const reserve = { pool: POOLS[0] as string, event: swap.event, reserve0: 10n, reserve1: 20n };
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 1n,
      tip,
      output: { ...outputOf([]), reserves: [reserve, { ...reserve, pool: POOLS[1] as string }] },
      directory,
      forkBound: 64,
    });
    expect(
      await database.owner.selectFrom('market.pool_reserves').select(['pool_id', 'reserve0', 'reserve1']).execute(),
    ).toEqual([{ pool_id: '1', reserve0: '10', reserve1: '20' }]);
  });

  it('rejects a batch with a pool that has no row, before the checkpoint moves', async () => {
    const output = outputOf([swapAt(POOLS[1] as string, 1_800_000_100, 3, Q96, 5n)]);
    await expect(
      flush({
        db: database.indexer,
        chainNo: CHAIN_NO,
        expect: 2n,
        tip: { ...tip, block: 101n },
        output,
        directory,
        forkBound: 64,
      }),
    ).rejects.toThrow(`pools without a row: ${POOLS[1]}`);
    expect((await database.owner.selectFrom('market.swaps').selectAll().execute()).length).toBe(2);
    expect((await getCheckpoint(database.indexer, key))?.cursor_block).toBe('100');
  });

  it('keeps logs from one transaction across pools, including legacy replay and audit repair', async () => {
    const db = await createTestDatabase(inject('databaseUrl'), refs);
    try {
      await startCheckpoint(db.indexer, key);
      const pools: PoolDirectory = new Map(
        POOLS.map((pool, i) => [pool, { poolId: String(i + 1), decimals0: 18, decimals1: 6 }]),
      );
      const swaps = [
        swapAt(POOLS[0] as string, 1_800_000_030, 7, Q96, 10n),
        swapAt(POOLS[0] as string, 1_800_000_030, 0, Q96, 20n),
        swapAt(POOLS[1] as string, 1_800_000_030, 9, Q96, 30n),
      ];
      const txHash = swaps[0]?.event.txHash as string;
      const events = swaps.map((swap) => ({ ...swap, event: { ...swap.event, txHash } }));
      const write = (expect: bigint, selected: typeof events) =>
        flush({
          db: db.indexer,
          chainNo: CHAIN_NO,
          expect,
          tip,
          output: outputOf(selected),
          directory: pools,
          forkBound: 64,
        });
      // Seed a row as the previous writer stored it; its actual log index is nonzero.
      await write(0n, events);
      expect(await db.owner.selectFrom('market.swaps').selectAll().execute()).toHaveLength(3);
      await db.owner.deleteFrom('market.swaps').where('event_index', '!=', 7).execute();
      await db.owner.updateTable('market.swaps').set({ event_ordinal: 0 }).execute();
      await write(1n, events);
      const stored = () => db.owner.selectFrom('market.swaps').selectAll().orderBy('event_index').execute();
      const rows = await stored();
      expect(rows.map((row) => [row.event_index, row.event_ordinal, row.pool_id])).toEqual([
        [0, 1, '1'],
        [7, 0, '1'],
        [9, 10, '2'],
      ]);
      const candles = () =>
        db.owner.selectFrom('market.candles_ltf').selectAll().orderBy('pool_id').orderBy('resolution').execute();
      const folded = await candles();
      expect(
        folded.filter((row) => row.resolution === '1m').map((row) => [row.pool_id, row.trades, row.volume0]),
      ).toEqual([
        ['1', 2, '30'],
        ['2', 1, '30'],
      ]);
      await write(2n, events);
      expect(await stored()).toEqual(rows);
      expect(await candles()).toEqual(folded);
    } finally {
      await db.close();
    }
  }, 120_000);
});
