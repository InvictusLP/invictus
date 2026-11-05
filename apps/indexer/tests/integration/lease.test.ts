import { CasError, getCheckpoint, startCheckpoint } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { databaseLease, takeCheckpoint } from '../../src/engine/runtime/lease.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const lease = (holder: string) => ({ kind: 'indexer' as const, scope: 'robinhood', holder });
const directory: PoolDirectory = new Map([[POOLS[0] as string, { poolId: '1', decimals0: 18, decimals1: 6 }]]);

describe('the chain lease on Postgres', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase(
      inject('databaseUrl'),
      POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex')),
    );
    await startCheckpoint(database.indexer, key);
  }, 120_000);

  afterAll(async () => {
    await database.close();
  });

  it('gives the chain to one process at a time and hands it on when released or lapsed', async () => {
    const [a, b] = [databaseLease(database.indexer, lease('a')), databaseLease(database.indexer, lease('b'))];
    expect(await a.acquire(60_000)).toBe(true);
    expect(await b.acquire(60_000)).toBe(false);
    expect(await b.renew(60_000)).toBe(false);
    expect(await a.renew(60_000)).toBe(true);
    await a.release();
    expect(await a.renew(60_000)).toBe(false);
    expect(await b.acquire(60_000)).toBe(true);
    expect(await b.renew(1)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await b.renew(60_000)).toBe(false);
    expect(await a.acquire(60_000)).toBe(true);
  }, 120_000);

  it('I8: a writer that read the checkpoint before a takeover fails its flush, and the new holder continues', async () => {
    const stale = await takeCheckpoint(database.indexer, key);
    const output = outputOf([swapAt(POOLS[0] as string, 1_800_000_030, 1, 2n ** 96n, 10n)]);
    const tip = { block: 100n, hash: Buffer.alloc(32, 1) };

    const fresh = await takeCheckpoint(database.indexer, key);
    expect(fresh.revision).toBe(stale.revision + 1n);
    await expect(
      flush({ db: database.indexer, chainNo: CHAIN_NO, expect: stale.revision, tip, output, directory, forkBound: 64 }),
    ).rejects.toBeInstanceOf(CasError);
    expect((await database.owner.selectFrom('market.swaps').selectAll().execute()).length).toBe(0);

    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: fresh.revision,
      tip,
      output,
      directory,
      forkBound: 64,
    });
    expect((await getCheckpoint(database.indexer, key))?.cursor_block).toBe('100');
  }, 120_000);

  it('refuses to take over a chain with no checkpoint', async () => {
    await expect(takeCheckpoint(database.indexer, { ...key, dataset: 'missing' })).rejects.toThrow('does not exist');
  }, 120_000);
});
