import { CasError, getCheckpoint, startCheckpoint } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { SwapEvent } from '../../src/engine/indexing/context.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { rollback } from '../../src/engine/store/rollback.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const T0 = 1_800_000_000; // on an hour
const [A, B] = POOLS as [string, string];
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const hash = (n: number) => Buffer.alloc(32, n);

/** The chain as the first batch saw it: swaps in two pools over two minutes of the first hour. */
const canonical: SwapEvent[] = [
  swapAt(A, T0 + 10, 1, Q96, 10n),
  swapAt(B, T0 + 62, 2, 3n * Q96, 7n),
  swapAt(A, T0 + 70, 3, 2n * Q96, 20n),
];
/**
 * A fork of that chain: a swap in a minute the canonical chain holds (pool B), one in a minute of the same
 * five-minute candle that only the fork holds, and one in the next hour (pool A).
 */
const orphaned: SwapEvent[] = [
  swapAt(B, T0 + 75, 4, 5n * Q96, 40n),
  swapAt(A, T0 + 130, 6, 6n * Q96, 50n),
  swapAt(A, T0 + 3_700, 5, 9n * Q96, 80n),
];
const tipOf = (swaps: readonly SwapEvent[]) => ({
  block: BigInt(Math.max(...swaps.map((swap) => swap.event.block))),
  hash: hash(swaps.length),
});

describe('replay and rollback', () => {
  let databases: TestDatabase[] = [];
  let directory: PoolDirectory;

  const open = async (): Promise<TestDatabase> => {
    const database = await createTestDatabase(inject('databaseUrl'), refs);
    databases.push(database);
    await startCheckpoint(database.indexer, key);
    return database;
  };
  const write = (database: TestDatabase, expect: bigint, swaps: readonly SwapEvent[]) =>
    flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect,
      tip: tipOf(swaps),
      output: outputOf(swaps),
      directory,
      forkBound: 64,
    });

  /** Everything the batches derived from the swaps, in a stable order. */
  const stored = async (database: TestDatabase) => {
    const { owner } = database;
    return {
      swaps: await owner
        .selectFrom('market.swaps')
        .selectAll()
        .orderBy('block_number')
        .orderBy('event_index')
        .execute(),
      ltf: await owner
        .selectFrom('market.candles_ltf')
        .selectAll()
        .orderBy('pool_id')
        .orderBy('resolution')
        .orderBy('bucket')
        .execute(),
      htf: await owner
        .selectFrom('market.candles_htf')
        .selectAll()
        .orderBy('pool_id')
        .orderBy('resolution')
        .orderBy('bucket')
        .execute(),
      state: await owner.selectFrom('market.pool_state').selectAll().orderBy('pool_id').execute(),
    };
  };

  beforeAll(async () => {
    const first = await open();
    const { rows } = await (await import('kysely')).sql<{ pool_id: string; pool_ref: Buffer }>`
      SELECT pool_id, pool_ref FROM market.pools`.execute(first.owner);
    directory = new Map(
      rows.map((row) => [
        `0x${row.pool_ref.toString('hex')}`,
        { poolId: String(row.pool_id), decimals0: 18, decimals1: 6 },
      ]),
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
    databases = [];
  }, 120_000);

  it('I4: the candles and pool state of batches flushed one by one equal a replay of the stored swaps as one batch', async () => {
    const [split, whole] = [await open(), await open()];
    const all = [...canonical, ...orphaned];
    let revision = 0n;
    for (const batch of [all.slice(0, 1), all.slice(1, 4), all.slice(4)]) await write(split, revision++, batch);
    await write(whole, 0n, all);

    const [left, right] = [await stored(split), await stored(whole)];
    expect(left.swaps).toHaveLength(all.length);
    expect(left.ltf.length).toBeGreaterThan(0);
    expect(left).toEqual(right);
  }, 120_000);

  it('I4: undoing the orphaned blocks leaves what a database that never saw them holds', async () => {
    const [forked, plain] = [await open(), await open()];
    await write(forked, 0n, canonical);
    await write(forked, 1n, orphaned);
    await write(plain, 0n, canonical);

    const changed = await rollback({
      db: forked.indexer,
      chainNo: CHAIN_NO,
      expect: 2n,
      to: tipOf(canonical),
      directory,
    });
    expect([...changed].sort()).toEqual(['1', '2']);
    expect(await stored(forked)).toEqual(await stored(plain));
    const checkpoint = await getCheckpoint(forked.indexer, key);
    expect([checkpoint?.cursor_block, checkpoint?.revision]).toEqual([tipOf(canonical).block.toString(), '3']);
  }, 120_000);

  it('leaves a pool whose every swap was orphaned without a price rather than the orphaned one', async () => {
    const database = await open();
    await write(database, 0n, [canonical[0] as SwapEvent]);
    await write(database, 1n, [swapAt(B, T0 + 100, 7, 4n * Q96, 3n)]);
    await rollback({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 2n,
      to: tipOf([canonical[0] as SwapEvent]),
      directory,
    });

    const state = await database.owner.selectFrom('market.pool_state').selectAll().orderBy('pool_id').execute();
    expect(state.map((row) => [row.pool_id, row.sqrt_price, row.tick, row.liquidity])).toEqual([
      ['1', Q96.toString(), 0, '1000000'],
      ['2', null, null, null],
    ]);
    expect(
      (await database.owner.selectFrom('market.candles_ltf').select('pool_id').execute()).map((r) => r.pool_id),
    ).not.toContain('2');
  }, 120_000);

  it('fails on a stale checkpoint revision and changes nothing', async () => {
    const database = await open();
    await write(database, 0n, canonical);
    await write(database, 1n, orphaned);
    const before = await stored(database);
    await expect(
      rollback({ db: database.indexer, chainNo: CHAIN_NO, expect: 1n, to: tipOf(canonical), directory }),
    ).rejects.toBeInstanceOf(CasError);
    expect(await stored(database)).toEqual(before);
  }, 120_000);
});
