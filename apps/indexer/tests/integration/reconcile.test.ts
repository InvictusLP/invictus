import { candleKey, poolKey, swapStreamKey, topicChannel } from '@invictus/contracts/internal';
import { padRevision, publishCandle, publishPoolDelta, publishSwaps } from '@invictus/data';
import { startCheckpoint } from '@invictus/db';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { reconcileLive } from '../../src/engine/publish/reconcile.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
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
  const port = () => ({
    run: async (script: string, keys: readonly string[], args: readonly string[]) =>
      redis.eval(script, keys.length, ...keys, ...args),
    command: async (words: readonly string[]) => redis.call(words[0] as string, ...words.slice(1)),
  });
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
});
