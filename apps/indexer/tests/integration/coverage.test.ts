import { startCheckpoint } from '@invictus/db';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const DAY = 86_400;
const START = 1_800_000_000 - (1_800_000_000 % DAY);

describe('candle coverage', () => {
  let database: TestDatabase;
  let revision = 0n;
  let block = 0;
  const directory: PoolDirectory = new Map([[POOLS[0] as string, { poolId: '1', decimals0: 18, decimals1: 6 }]]);

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), refs);
    await startCheckpoint(database.indexer, key);
    revision = BigInt(
      (await database.owner.selectFrom('network.checkpoints').select('revision').executeTakeFirstOrThrow()).revision,
    );
  }, 120_000);

  afterAll(async () => {
    await database.close();
  });

  const flushAt = async (...offsets: number[]) => {
    block += 1;
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      forkBound: 64,
      expect: revision,
      tip: { block: BigInt(block), hash: Buffer.alloc(32, 1) },
      output: outputOf(offsets.map((offset, n) => swapAt(POOLS[0] as string, START + offset, block * 10 + n, Q96, 5n))),
      directory,
    });
    revision += 1n;
  };
  const coverage = async (resolution: string) => {
    const { rows } = await sql<{ starts: string; ends: string; basis: string }>`
      SELECT extract(epoch FROM starts_at)::bigint AS starts, extract(epoch FROM ends_at)::bigint AS ends, basis
      FROM market.candle_coverage WHERE resolution = ${resolution}`.execute(database.owner);
    return rows.map((row) => [Number(row.starts) - START, Number(row.ends) - START, row.basis]);
  };

  it('claims the whole buckets after the first swap up to the last, and grows with each batch', async () => {
    await flushAt(10, 250);
    expect(await coverage('1m')).toEqual([[60, 240, 'swap']]);
    expect(await coverage('5m')).toEqual([]);
    await flushAt(400);
    expect(await coverage('1m')).toEqual([[60, 360, 'swap']]);
    await flushAt(700);
    expect(await coverage('1m')).toEqual([[60, 660, 'swap']]);
    expect(await coverage('5m')).toEqual([[300, 600, 'swap']]);
  });

  it('starts no coverage without a whole bucket', async () => {
    expect(await coverage('1d')).toEqual([]);
  });
});
