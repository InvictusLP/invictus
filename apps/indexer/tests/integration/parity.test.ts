import { poolKey } from '@invictus/contracts/internal';
import { padRevision } from '@invictus/data';
import { startCheckpoint } from '@invictus/db';
import { Redis } from 'ioredis';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { publishWarm } from '../../src/engine/publish/warm.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));

describe('Postgres and Redis parity', () => {
  let database: TestDatabase;
  let redis: Redis;
  let directory: PoolDirectory;

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), refs);
    await startCheckpoint(database.indexer, { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' });
    redis = new Redis(inject('redisUrl'));
    const { rows } = await sql<{
      pool_id: string;
      pool_ref: Buffer;
    }>`SELECT pool_id, pool_ref FROM market.pools`.execute(database.owner);
    directory = new Map(
      rows.map((row) => [
        `0x${row.pool_ref.toString('hex')}`,
        { poolId: String(row.pool_id), decimals0: 18, decimals1: 6 },
      ]),
    );
  }, 120_000);

  afterAll(async () => {
    redis.disconnect();
    await database.close();
  });

  const port = () => ({
    run: (script: string, keys: readonly string[], args: readonly string[]) =>
      redis.eval(script, keys.length, ...keys, ...args),
    command: (words: readonly string[]) => redis.call(words[0] as string, ...(words.slice(1) as string[])),
  });

  it('I5: Redis holds the revision Postgres holds after publish, and publishing again changes nothing (I3)', async () => {
    const output = outputOf([
      swapAt(POOLS[0] as string, 1_800_000_030, 1, Q96, 10n),
      swapAt(POOLS[0] as string, 1_800_000_050, 2, 2n * Q96, 20n),
    ]);
    const tip = { block: 100n, hash: Buffer.alloc(32, 1) };
    await flush({ db: database.indexer, chainNo: CHAIN_NO, expect: 0n, tip, output, directory, forkBound: 64 });
    const stored = await publishWarm(port(), 'local', directory, output.touched, 8);
    const poolId = (directory.get(POOLS[0] as string) as { poolId: string }).poolId;
    expect(stored).toEqual([poolId]);

    const row = await database.owner
      .selectFrom('market.pool_state')
      .selectAll()
      .where('pool_id', '=', poolId)
      .executeTakeFirstOrThrow();
    const held = await redis.hgetall(poolKey('local', poolId));
    expect(held.rev).toBe(padRevision(BigInt(row.revision)));
    expect(held.sqrtPrice).toBe(String(row.sqrt_price));

    expect(await publishWarm(port(), 'local', directory, output.touched, 8)).toEqual([]);
    expect(await redis.hgetall(poolKey('local', poolId))).toEqual(held);
  });
});
