import { candleKey, poolKey, swapStreamKey, topicChannel } from '@invictus/contracts/internal';
import { livePort, padRevision, publishCandle, publishPoolDelta, publishSwaps } from '@invictus/data';
import { readInvalidations, recordInvalidations, startCheckpoint } from '@invictus/db';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { reconcileLive } from '../../src/engine/publish/reconcile.ts';
import { takeCheckpoint } from '../../src/engine/runtime/lease.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { rollback } from '../../src/engine/store/rollback.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const Q96 = 2n ** 96n;
const env = 'local' as const;
const bounds = { length: 100, ttlSeconds: 600 };
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const pool = POOLS[0] as string;
const directory: PoolDirectory = new Map([[pool, { poolId: '1', decimals0: 18, decimals1: 6 }]]);

describe('reconcileLive against Postgres and Redis', () => {
  let database: TestDatabase;
  let redis: Redis;
  let subscriber: Redis;
  const port = () => livePort(redis);
  const ids = async () => (await redis.xrange(swapStreamKey(env, '1'), '-', '+')).map(([id]) => id);

  beforeAll(async () => {
    database = await createTestDatabase(
      inject('databaseUrl'),
      POOLS.map((p) => Buffer.from(p.slice(2), 'hex')),
    );
    redis = new Redis(inject('redisUrl'));
    subscriber = new Redis(inject('redisUrl'));
    await startCheckpoint(database.indexer, key);
    // Three blocks of swaps (1000 to 1002) are committed; nothing was published.
    const output = outputOf([
      swapAt(pool, 2000, 1, Q96, 10n),
      swapAt(pool, 2002, 2, 2n * Q96, 20n),
      swapAt(pool, 2004, 3, 3n * Q96, 30n),
    ]);
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 0n,
      tip: { block: 1002n, hash: Buffer.alloc(32, 1) },
      output,
      directory,
      forkBound: 64,
    });
  }, 120_000);

  afterAll(async () => {
    redis.disconnect();
    subscriber.disconnect();
    await database.close();
  });

  const run = (tip: bigint) =>
    reconcileLive({
      db: database.indexer,
      port: port(),
      env,
      chainNo: CHAIN_NO,
      directory,
      tip,
      window: 64,
      bounds,
      concurrency: 2,
    });

  it('publishes what a committed batch left unpublished, once however often it runs', async () => {
    const messages: { writer: string }[] = [];
    await subscriber.subscribe(topicChannel(env, 'pool/1'));
    subscriber.on('message', (_c: string, text: string) => messages.push(JSON.parse(text)));
    expect(await run(1002n)).toBe(1);
    expect(await ids()).toEqual(['1000-1', '1001-2', '1002-3']);
    expect(await redis.hget(poolKey(env, '1'), 'sqrtPrice')).toBe((3n * Q96).toString());
    expect(JSON.parse((await redis.hget(candleKey(env, '1', '1m'), 'json')) as string)).toMatchObject({
      interval: '1m',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(messages.some((m) => m.writer === 'swaps')).toBe(true);

    await run(1002n);
    expect(await ids()).toEqual(['1000-1', '1001-2', '1002-3']);
  });

  it('drops live data above the committed state that a failed rollback cleanup left, then republishes', async () => {
    // Orphans of blocks the rollback removed: a swap above the tip, a warm revision and a candle above the state's.
    const orphan = { id: '1500-0', time: 1, amount0: '1', amount1: '-1', txHash: `0x${'a'.repeat(64)}`, sender: null };
    await publishSwaps(port(), env, '1', [orphan], bounds);
    await publishPoolDelta(port(), env, '1', {
      writer: 'event',
      rev: (1500n << 32n).toString(),
      fields: { tick: '999' },
    });
    await publishCandle(port(), env, '1', 1500n << 32n, {
      interval: '1m',
      time: 1,
      quote: { open: '9', high: '9', low: '9', close: '9' },
      volume_token0: '1',
      volume_token1: '1',
      token0_usd: null,
      token1_usd: null,
      usd_coverage: 'none',
      basis: 'swap',
      trades: 1,
    });
    expect(await ids()).toContain('1500-0');
    await run(1002n);
    expect(await ids()).toEqual(['1000-1', '1001-2', '1002-3']);
    expect(await redis.hget(poolKey(env, '1'), 'tick')).not.toBe('999');
    expect(await redis.hget(poolKey(env, '1'), 'rev')).toBe(padRevision((1002n << 32n) | 3n));
    expect(JSON.parse((await redis.hget(candleKey(env, '1', '1m'), 'json')) as string).quote.close).not.toBe('9');
  });

  it('covers nothing for a pool that did not change in the window', async () => {
    expect(await run(5000n)).toBe(0);
  });
  it('retries interrupted rollback cleanup for a sparse pool outside the recovery window', async () => {
    const canonicalCandle = await redis.hget(candleKey(env, '1', '1m'), 'json');
    const cp = await takeCheckpoint(database.indexer, key);
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: cp.revision,
      tip: { block: 5000n, hash: Buffer.alloc(32, 2) },
      output: outputOf([swapAt(pool, 10000, 4, 9n * Q96, 40n)]),
      directory,
      forkBound: 64,
    });
    await run(5000n);
    const committed = await takeCheckpoint(database.indexer, key);
    await rollback({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: committed.revision,
      to: { block: 4999n, hash: Buffer.alloc(32, 3) },
      directory,
    });
    const pending = () => database.indexer.selectFrom('market.pool_invalidations').selectAll().execute();
    expect(await pending()).toHaveLength(1);
    // Fail after some Redis cleanup has already happened: the next attempt must still notify subscribers.
    const actual = port();
    await expect(
      reconcileLive({
        db: database.indexer,
        port: {
          ...actual,
          pipeline: async (calls) => {
            if (calls.some((call) => 'words' in call && call.words[0] === 'PUBLISH')) throw new Error('interrupted');
            return actual.pipeline(calls);
          },
        },
        env,
        chainNo: CHAIN_NO,
        directory,
        tip: 4999n,
        window: 64,
        bounds,
        concurrency: 2,
      }),
    ).rejects.toThrow('interrupted');
    expect(await pending()).toHaveLength(1);
    const resets: string[] = [];
    const onMessage = (_channel: string, message: string) => {
      if (JSON.parse(message).writer === 'reset') resets.push(message);
    };
    subscriber.on('message', onMessage);
    expect(await run(4999n)).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    subscriber.off('message', onMessage);
    expect(resets.length).toBeGreaterThan(0);
    expect(await pending()).toEqual([]);
    expect(await ids()).not.toContain('5000-4');
    expect(await redis.hget(poolKey(env, '1'), 'sqrtPrice')).toBe((3n * Q96).toString());
    expect(await redis.hget(candleKey(env, '1', '1m'), 'json')).toBe(canonicalCandle);
    expect(await run(4999n)).toBe(0);
  });
  it('cleans a deleted pool even when the directory is empty', async () => {
    await database.indexer
      .insertInto('market.pool_invalidations')
      .values({ chain_no: CHAIN_NO, pool_id: '999', block_number: '4999' })
      .execute();
    await redis.hset(poolKey(env, '999'), 'tick', '999');
    await redis.hset(candleKey(env, '999', '1m'), 'json', '{}');
    await publishSwaps(
      port(),
      env,
      '999',
      [{ id: '5000-0', time: 10000, amount0: '1', amount1: '-1', txHash: `0x${'a'.repeat(64)}`, sender: null }],
      bounds,
    );
    expect(
      await reconcileLive({
        db: database.indexer,
        port: port(),
        env,
        chainNo: CHAIN_NO,
        directory: new Map(),
        tip: 4999n,
        window: 64,
        bounds,
        concurrency: 2,
      }),
    ).toBe(1);
    expect(await redis.exists(poolKey(env, '999'), candleKey(env, '999', '1m'), swapStreamKey(env, '999'))).toBe(0);
    expect(await database.indexer.selectFrom('market.pool_invalidations').selectAll().execute()).toEqual([]);
  });
  it('rebuilds the whole retained stream of a pool whose audit deletion is still owed, and answers the debt once', async () => {
    await redis.del(swapStreamKey(env, '1'));
    await publishSwaps(
      port(),
      env,
      '1',
      [{ id: '1-0', time: 1, amount0: '1', amount1: '-1', txHash: `0x${'b'.repeat(64)}`, sender: null }],
      bounds,
    );
    await database.indexer
      .insertInto('market.pool_invalidations')
      .values([{ chain_no: CHAIN_NO, pool_id: '1', block_number: null }])
      .execute();
    // A later rollback debt for the same pool must not turn the rebuild back into a partial repair.
    await recordInvalidations(database.indexer, CHAIN_NO, [{ poolId: '1', block: '1000' }]);
    expect(await readInvalidations(database.indexer, CHAIN_NO)).toEqual([{ poolId: '1', block: null }]);
    expect(await run(1002n)).toBe(1);
    expect(await ids()).not.toContain('1-0');
    expect(await ids()).toEqual(expect.arrayContaining(['1000-1', '1001-2', '1002-3']));
    expect(await readInvalidations(database.indexer, CHAIN_NO)).toEqual([]);
  });
});
