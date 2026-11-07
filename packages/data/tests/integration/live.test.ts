import { randomUUID } from 'node:crypto';
import { SWAP_LIMIT } from '@invictus/contracts';
import {
  candleKey,
  dueFailKey,
  dueKey,
  poolKey,
  swapStreamKey,
  tokenPriceKey,
  topicChannel,
  watermarkKey,
} from '@invictus/contracts/internal';
import fc from 'fast-check';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  attended,
  clearFails,
  doneDue,
  failDue,
  heartbeat,
  holds,
  livePort,
  markDue,
  padRevision,
  publishCandle,
  publishPoolDelta,
  publishSwaps,
  publishTokenPrice,
  publishTokenPrices,
  publishWatermark,
  readPoolFields,
  readWatermark,
  rollbackSwaps,
  takeDue,
  trim,
} from '../../src/index.ts';
import { DUE_MARK } from '../../src/live/scripts/due-mark.ts';
import { SET_IF_NEWER } from '../../src/live/scripts/set-if-newer.ts';

const env = 'local';
let redis: Redis;
let subscriber: Redis;
const port = () => livePort(redis);
// Each case works on a chain or pool of its own, so cases never see each other's keys.
const unique = () => randomUUID();

beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
  subscriber = new Redis(inject('redisUrl'));
});
afterAll(async () => {
  redis.disconnect();
  subscriber.disconnect();
});

describe('failed reads of due members', () => {
  it('puts a member back later, counts the failures, and gives up at the last attempt', async () => {
    const chain = unique();
    await markDue(port(), env, chain, [{ member: 'p|balances', deadline: 100 }], 10);
    const results = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const [taken] = await takeDue(port(), env, chain, 1_000_000, 10);
      results.push(await failDue(port(), env, chain, taken as never, 1_000, { baseMs: 100, capMs: 150 }, 3));
      // 100 ms after the first failure, then doubled to 200 and held at the 150 cap.
      if (attempt < 3)
        expect(await redis.zscore(dueKey(env, chain), 'p|balances')).toBe(`${1_000 + (attempt === 1 ? 100 : 150)}`);
    }
    expect(results).toEqual([
      { outcome: 'retry', attempts: 1 },
      { outcome: 'retry', attempts: 2 },
      { outcome: 'gave-up', attempts: 3 },
    ]);
    expect(await takeDue(port(), env, chain, 1_000_000, 10)).toEqual([]);
    expect(await redis.hlen(dueFailKey(env, chain))).toBe(0);
  });

  it('leaves a member marked again during the read, and forgets failures once a read succeeds', async () => {
    const chain = unique();
    await markDue(port(), env, chain, [{ member: 'p|depth', deadline: 100 }], 10);
    const [taken] = await takeDue(port(), env, chain, 1_000, 10);
    await markDue(port(), env, chain, [{ member: 'p|depth', deadline: 50 }], 10);
    expect(await failDue(port(), env, chain, taken as never, 900, { baseMs: 10, capMs: 10 }, 3)).toEqual({
      outcome: 'remarked',
      attempts: 0,
    });
    expect(await takeDue(port(), env, chain, 1_000, 10)).toEqual([{ member: 'p|depth', deadline: 50 }]);

    await failDue(port(), env, chain, { member: 'p|depth', deadline: 50 }, 60, { baseMs: 10, capMs: 10 }, 3);
    expect(await redis.hget(dueFailKey(env, chain), 'p|depth')).toBe('1');
    await clearFails(port(), env, chain, ['p|depth']);
    expect(await redis.hget(dueFailKey(env, chain), 'p|depth')).toBeNull();
  });

  it('refuses a retry delay of zero, which would retry at once', async () => {
    const taken = { member: 'p|depth', deadline: 1 };
    await expect(failDue(port(), env, unique(), taken, 0, { baseMs: 0, capMs: 10 }, 3)).rejects.toThrow(RangeError);
    await expect(failDue(port(), env, unique(), taken, 0, { baseMs: 10, capMs: 0 }, 3)).rejects.toThrow(RangeError);
  });
});

describe('set-if-newer', () => {
  it('keeps the write with the highest revision whatever the order, and never lets an older one overwrite it', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 0, max: 10_000 }), { minLength: 1, maxLength: 12 }),
        async (revisions) => {
          const pool = unique();
          for (const rev of revisions)
            await publishPoolDelta(port(), env, pool, {
              writer: 'event',
              rev: String(rev),
              fields: { price: `p${rev}` },
            });
          const newest = Math.max(...revisions);
          expect(await redis.hgetall(poolKey(env, pool))).toEqual({ rev: padRevision(newest), price: `p${newest}` });
        },
      ),
      { numRuns: 40 },
    );
  });

  it('compares revisions as text, exact past 2^53 where a Lua number is not', async () => {
    const key = poolKey(env, unique());
    const write = (rev: bigint, value: string) =>
      port().run(SET_IF_NEWER, [key], ['', '', 'rev', padRevision(rev), 'v', value]);
    const high = (1n << 60n) + 1n;
    expect(await write(high, 'newer')).toBe(1);
    expect(await write(high - 1n, 'older')).toBe(0);
    expect(await write(high, 'same')).toBe(0);
    expect(await redis.hget(key, 'v')).toBe('newer');
  });

  it('merges the read writer’s fields at an equal revision and refuses an older one', async () => {
    const pool = unique();
    const p = port();
    const read = (readRev: string, fields: Record<string, string>) =>
      publishPoolDelta(p, env, pool, { writer: 'read', readRev, fields });
    expect(await read('7', { a: '1' })).toBe(true);
    expect(await read('7', { b: '2' })).toBe(true);
    expect(await read('6', { c: '3' })).toBe(false);
    expect(await redis.hgetall(poolKey(env, pool))).toMatchObject({ a: '1', b: '2' });
    expect(await redis.hget(poolKey(env, pool), 'c')).toBeNull();
  });

  it('stores a revision past 2^53 exactly, as the text the writers send', async () => {
    const pool = unique();
    const big = ((1n << 60n) + 1n).toString();
    expect(await publishPoolDelta(port(), env, pool, { writer: 'event', rev: big, fields: { price: '1' } })).toBe(true);
    expect(await redis.hget(poolKey(env, pool), 'rev')).toBe(padRevision(BigInt(big)));
  });

  it('keeps the event writer’s and the read writer’s fields apart, each under its own revision', async () => {
    const pool = unique();
    const p = port();
    expect(await publishPoolDelta(p, env, pool, { writer: 'event', rev: '5', fields: { price: '1' } })).toBe(true);
    expect(await publishPoolDelta(p, env, pool, { writer: 'read', readRev: '2', fields: { tvl: '9' } })).toBe(true);
    expect(await publishPoolDelta(p, env, pool, { writer: 'event', rev: '4', fields: { price: '0' } })).toBe(false);
    expect(await publishPoolDelta(p, env, pool, { writer: 'read', readRev: '3', fields: { tvl: '10' } })).toBe(true);
    expect(await redis.hgetall(poolKey(env, pool))).toEqual({
      rev: padRevision(5),
      price: '1',
      readRev: padRevision(3),
      tvl: '10',
    });
  });

  it('refuses a revision that is not 19 digits', async () => {
    await expect(port().run(SET_IF_NEWER, [unique()], ['', '', 'rev', '12', 'v', '1'])).rejects.toThrow(/19 digits/);
  });

  it('refuses a field named like a revision field and writes nothing', async () => {
    const pool = unique();
    for (const name of ['rev', 'readRev'])
      await expect(
        publishPoolDelta(port(), env, pool, { writer: 'event', rev: '1', fields: { [name]: 'x' } }),
      ).rejects.toThrow(/revision field/);
    expect(await redis.exists(poolKey(env, pool))).toBe(0);
  });

  it('refuses a numeric revision past 2^53 and takes it as a bigint through padRevision', async () => {
    expect(() => padRevision(2 ** 53)).toThrow(RangeError);
    expect(padRevision(2n ** 60n)).toHaveLength(19);
  });

  it('publishes the delta only when the fields were stored', async () => {
    const pool = unique();
    const channel = topicChannel(env, `pool/${pool}`);
    const seen: string[] = [];
    subscriber.on('message', (_c, message) => seen.push(message));
    await subscriber.subscribe(channel);
    const fresh = { writer: 'event', rev: '10', fields: { price: '2' } } as const;
    await publishPoolDelta(port(), env, pool, fresh);
    await publishPoolDelta(port(), env, pool, { writer: 'event', rev: '9', fields: { price: '1' } });
    await redis.ping();
    await new Promise((r) => setTimeout(r, 100));
    expect(seen).toEqual([JSON.stringify(fresh)]);
  });
});

describe('due queue', () => {
  it('moves a deadline earlier and never later, like a model that keeps the minimum', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.array(
            fc.record({
              member: fc.constantFrom('a|depth', 'b|balances', 'c|depth'),
              deadline: fc.integer({ min: 0, max: 1000 }),
            }),
            {
              minLength: 1,
              maxLength: 5,
            },
          ),
          { minLength: 1, maxLength: 8 },
        ),
        async (batches) => {
          const chain = unique();
          const model = new Map<string, number>();
          for (const batch of batches) {
            await markDue(port(), env, chain, batch, 100);
            for (const { member, deadline } of batch)
              model.set(member, Math.min(model.get(member) ?? Number.POSITIVE_INFINITY, deadline));
          }
          const got = await takeDue(port(), env, chain, 1000, 100);
          const expected = [...model]
            .map(([member, deadline]) => ({ member, deadline }))
            .sort((x, y) => x.deadline - y.deadline || (x.member < y.member ? -1 : 1));
          expect(got).toEqual(expected);
        },
      ),
      { numRuns: 40 },
    );
  });

  it('takes only what is due by the bound, earliest first and at most the limit, and removes nothing', async () => {
    const chain = unique();
    await markDue(
      port(),
      env,
      chain,
      [
        { member: 'late|depth', deadline: 900 },
        { member: 'b|depth', deadline: 20 },
        { member: 'a|depth', deadline: 10 },
        { member: 'c|depth', deadline: 30 },
      ],
      100,
    );
    expect(await takeDue(port(), env, chain, 30, 2)).toEqual([
      { member: 'a|depth', deadline: 10 },
      { member: 'b|depth', deadline: 20 },
    ]);
    expect((await takeDue(port(), env, chain, 30, 10)).map((d) => d.member)).toEqual(['a|depth', 'b|depth', 'c|depth']);
  });

  it('keeps a member that was marked again during the read, and removes the ones that were not', async () => {
    const chain = unique();
    await markDue(
      port(),
      env,
      chain,
      [
        { member: 'a|depth', deadline: 100 },
        { member: 'b|depth', deadline: 100 },
      ],
      100,
    );
    const taken = await takeDue(port(), env, chain, 100, 10);
    await markDue(port(), env, chain, [{ member: 'a|depth', deadline: 50 }], 100); // re-marked after the take, earlier
    expect(await doneDue(port(), env, chain, taken, 100)).toBe(1);
    expect(await takeDue(port(), env, chain, 1000, 10)).toEqual([{ member: 'a|depth', deadline: 50 }]);
  });

  it('matches a model of marks, takes and dones', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({
              op: fc.constant('mark' as const),
              member: fc.constantFrom('a|x', 'b|x', 'c|x', 'd|x'),
              deadline: fc.integer({ min: 0, max: 200 }),
            }),
            fc.record({
              op: fc.constant('cycle' as const),
              by: fc.integer({ min: 0, max: 200 }),
              remark: fc.option(
                fc.record({
                  member: fc.constantFrom('a|x', 'b|x', 'c|x', 'd|x'),
                  deadline: fc.integer({ min: 0, max: 200 }),
                }),
                { nil: undefined },
              ),
            }),
          ),
          { maxLength: 15 },
        ),
        async (ops) => {
          const chain = unique();
          const model = new Map<string, number>();
          const mark = (member: string, deadline: number) =>
            model.set(member, Math.min(model.get(member) ?? Number.POSITIVE_INFINITY, deadline));
          for (const op of ops) {
            if (op.op === 'mark') {
              await markDue(port(), env, chain, [{ member: op.member, deadline: op.deadline }], 100);
              mark(op.member, op.deadline);
            } else {
              const taken = await takeDue(port(), env, chain, op.by, 100);
              const modelTaken = [...model]
                .filter(([, d]) => d <= op.by)
                .map(([member, deadline]) => ({ member, deadline }));
              expect(new Set(taken.map((t) => `${t.member}@${t.deadline}`))).toEqual(
                new Set(modelTaken.map((t) => `${t.member}@${t.deadline}`)),
              );
              if (op.remark) {
                await markDue(port(), env, chain, [op.remark], 100);
                mark(op.remark.member, op.remark.deadline);
              }
              await doneDue(port(), env, chain, taken, 100);
              for (const t of taken) if (model.get(t.member) === t.deadline) model.delete(t.member);
            }
          }
          const rest = await takeDue(port(), env, chain, 1000, 100);
          expect(new Map(rest.map((d) => [d.member, d.deadline]))).toEqual(model);
        },
      ),
      { numRuns: 40 },
    );
  });

  it('splits a large batch into bounded script calls with the same result and counts', async () => {
    const chain = unique();
    const due = Array.from({ length: 7 }, (_, i) => ({ member: `m${i}|depth`, deadline: 100 - i }));
    expect(await markDue(port(), env, chain, due, 3)).toBe(7);
    expect(await markDue(port(), env, chain, due, 3)).toBe(0);
    const taken = await takeDue(port(), env, chain, 100, 100);
    expect(taken).toHaveLength(7);
    expect(await doneDue(port(), env, chain, taken, 2)).toBe(7);
    expect(await takeDue(port(), env, chain, 1000, 100)).toEqual([]);
    await expect(markDue(port(), env, chain, due, 0)).rejects.toThrow(RangeError);
  });

  it('refuses a deadline that is not whole milliseconds', async () => {
    for (const deadline of [Number.NaN, 1.5, Number.POSITIVE_INFINITY])
      await expect(markDue(port(), env, unique(), [{ member: 'a|x', deadline }], 100)).rejects.toThrow();
    await expect(port().run(DUE_MARK, [unique()], ['1.5', 'a|x'])).rejects.toThrow(/whole number/);
  });
});

describe('attention', () => {
  it('holds a level until its expiry and trims the expired members of every level', async () => {
    const chain = unique();
    const p = port();
    await heartbeat(p, env, 'hot', chain, 'pool1', 1000);
    await heartbeat(p, env, 'warm', chain, 'pool2', 500);
    expect(await holds(p, env, 'hot', chain, 'pool1', 999)).toBe(true);
    expect(await holds(p, env, 'hot', chain, 'pool1', 1000)).toBe(false);
    expect(await holds(p, env, 'hot', chain, 'other', 0)).toBe(false);
    expect(() => heartbeat(p, env, 'hot', chain, 'pool1', 1000.5)).toThrow(RangeError);
    await heartbeat(p, env, 'hot', chain, 'pool1', 800); // late and earlier: must not shorten the hold
    expect(await holds(p, env, 'hot', chain, 'pool1', 900)).toBe(true);
    await trim(p, env, chain, 600);
    expect(await redis.zcard(`${env}:att:warm:${chain}`)).toBe(0);
    expect(await redis.zcard(`${env}:att:hot:${chain}`)).toBe(1);
  });
});

describe('attended pools and watermark', () => {
  it('reads the same fields of many pools in one call', async () => {
    const [a, b] = [unique(), unique()];
    await redis.hset(poolKey(env, a), { tick: '5', liquidity: '9' });
    const rows = await readPoolFields(port(), env, [a, b], ['tick', 'sqrt_price', 'liquidity']);
    expect(rows.get(a)).toEqual(['5', null, '9']);
    expect(rows.get(b)).toEqual([null, null, null]);
    expect((await readPoolFields(port(), env, [], ['tick'])).size).toBe(0);
  });

  it('pages the pools holding a level past now, by expiry', async () => {
    const chain = unique();
    const p = port();
    for (const [pool, expiry] of [
      ['a', 100],
      ['b', 200],
      ['c', 300],
      ['gone', 50],
    ] as const)
      await heartbeat(p, env, 'warm', chain, pool, expiry);
    expect(await attended(p, env, 'warm', chain, 100, 0, 2)).toEqual(['b', 'c']);
    expect(await attended(p, env, 'warm', chain, 50, 1, 2)).toEqual(['b', 'c']);
    expect(await attended(p, env, 'warm', chain, 100, 2, 2)).toEqual([]);
  });

  it('reads the watermark block, and nothing for a missing or malformed one', async () => {
    const chain = unique();
    expect(await readWatermark(port(), env, chain)).toBeUndefined();
    await publishWatermark(port(), env, chain, { block: 42, blockTimeMs: 1, flushedAtMs: 2 });
    expect(await readWatermark(port(), env, chain)).toBe(42);
    await redis.hset(watermarkKey(env, chain), 'block', 'nope');
    expect(await readWatermark(port(), env, chain)).toBeUndefined();
  });
});

describe('watermark', () => {
  it('stores the latest flush with its message and ignores one for an earlier block', async () => {
    const chain = unique();
    const messages: string[] = [];
    await subscriber.subscribe(topicChannel(env, `wm/${chain}`));
    subscriber.on('message', (_channel, message) => messages.push(message));
    const at = (block: number, flushedAtMs: number) => ({ block, blockTimeMs: block * 1000, flushedAtMs });

    expect(await publishWatermark(port(), env, chain, at(10, 5))).toBe(true);
    expect(await publishWatermark(port(), env, chain, at(9, 6))).toBe(false);
    expect(await publishWatermark(port(), env, chain, at(10, 7))).toBe(true);
    expect(await redis.hgetall(watermarkKey(env, chain))).toEqual({
      block: '10',
      blockTimeMs: '10000',
      flushedAtMs: '7',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messages.map((message) => JSON.parse(message))).toEqual([at(10, 5), at(10, 7)]);
  });
});

describe('token price', () => {
  it('pushes a changed price under a newer revision and nothing for an older revision or an unchanged price', async () => {
    const token = unique();
    const messages: string[] = [];
    await subscriber.subscribe(topicChannel(env, `token/${token}`));
    subscriber.on('message', (channel, message) => {
      if (channel.endsWith(`token/${token}`)) messages.push(message);
    });
    const at = (value: string) => ({ status: 'exact' as const, value, observedAt: 5 });

    expect(await publishTokenPrice(port(), env, token, 10, at('2'))).toBe(true);
    expect(await publishTokenPrice(port(), env, token, 10, at('3'))).toBe(false);
    expect(await publishTokenPrice(port(), env, token, 9, at('3'))).toBe(false);
    expect(await publishTokenPrice(port(), env, token, 11, at('2'))).toBe(false);
    expect(await redis.hget(tokenPriceKey(env, token), 'rev')).toBe('11');
    expect(await publishTokenPrice(port(), env, token, 11, at('3'))).toBe(false);
    expect(await publishTokenPrice(port(), env, token, 12, at('3'))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messages.map((message) => JSON.parse(message))).toEqual([
      { rev: 10, price: at('2') },
      { rev: 12, price: at('3') },
    ]);
  });
});

describe('swaps and candles of a pool', () => {
  const bounds = { length: 60, ttlSeconds: 100 };
  const swap = (block: number, index: number) => ({
    id: `${block}-${index}`,
    time: 1_800_000_000 + block,
    amount0: '1000',
    amount1: '-3000',
    txHash: `0x${block.toString(16).padStart(64, '0')}`,
    sender: null,
  });
  const listen = async (pool: string) => {
    const messages: unknown[] = [];
    const channel = topicChannel(env, `pool/${pool}`);
    subscriber.on('message', (name: string, text: string) => {
      if (name === channel) messages.push(JSON.parse(text));
    });
    await subscriber.subscribe(channel);
    return messages;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it('publishes new swaps newest first once, and a redelivery of them nowhere', async () => {
    const pool = unique();
    const messages = await listen(pool);
    expect(await publishSwaps(port(), env, pool, [swap(10, 1), swap(10, 2), swap(11, 0)], bounds)).toBe(3);
    expect(await publishSwaps(port(), env, pool, [swap(10, 2), swap(11, 0), swap(12, 5)], bounds)).toBe(1);
    expect(await publishSwaps(port(), env, pool, [swap(10, 1), swap(12, 5)], bounds)).toBe(0);
    await settle();
    expect(messages.map((m) => (m as { swaps: { id: string }[] }).swaps.map((s) => s.id))).toEqual([
      ['11-0', '10-2', '10-1'],
      ['12-5'],
    ]);
    expect(await redis.xlen(swapStreamKey(env, pool))).toBe(4);
    expect(await redis.ttl(swapStreamKey(env, pool))).toBeGreaterThan(0);
  });

  it('holds the stream to its length and publishes at most a client page, whatever the burst', async () => {
    const pool = unique();
    const messages = await listen(pool);
    const burst = Array.from({ length: 500 }, (_, i) => swap(100 + i, 0));
    expect(await publishSwaps(port(), env, pool, burst, bounds)).toBe(SWAP_LIMIT);
    for (let round = 0; round < 3; round++)
      await publishSwaps(
        port(),
        env,
        pool,
        Array.from({ length: 40 }, (_, i) => swap(1000 + round * 40 + i, 0)),
        bounds,
      );
    await settle();
    expect(await redis.xlen(swapStreamKey(env, pool))).toBeLessThanOrEqual(bounds.length);
    expect(Math.max(...messages.map((m) => (m as { swaps: unknown[] }).swaps.length))).toBeLessThanOrEqual(SWAP_LIMIT);
    await expect(publishSwaps(port(), env, pool, [swap(1, 1)], { length: 10, ttlSeconds: 100 })).rejects.toThrow(
      RangeError,
    );
  });

  it('after a reorg keeps only the earlier swaps, publishes a reset, and takes the replacement swaps under the same ids', async () => {
    const pool = unique();
    const messages = await listen(pool);
    await publishSwaps(port(), env, pool, [swap(10, 1), swap(11, 0), swap(11, 2), swap(12, 5)], bounds);
    expect(await rollbackSwaps(port(), env, pool, 10, bounds)).toBe(3);
    const ids = async () => (await redis.xrange(swapStreamKey(env, pool), '-', '+')).map(([id]) => id);
    expect(await ids()).toEqual(['10-1']);
    expect(await redis.ttl(swapStreamKey(env, pool))).toBeGreaterThan(0);
    // The replacement chain reuses block 11 and 12 and is not refused as a duplicate.
    expect(await publishSwaps(port(), env, pool, [swap(10, 1), swap(11, 0), swap(12, 1)], bounds)).toBe(2);
    expect(await ids()).toEqual(['10-1', '11-0', '12-1']);
    await settle();
    expect(messages.map((m) => (m as { writer: string }).writer)).toEqual(['swaps', 'reset', 'swaps']);
    const quiet = unique();
    const quietMessages = await listen(quiet);
    expect(await rollbackSwaps(port(), env, quiet, 5, bounds)).toBe(0);
    await settle();
    expect(quietMessages).toEqual([]);
  });

  it('publishes the swaps the stream already holds when asked to, which a watcher drops by their id', async () => {
    const pool = unique();
    const messages = await listen(pool);
    await publishSwaps(port(), env, pool, [swap(30, 0), swap(31, 0)], bounds);
    expect(await publishSwaps(port(), env, pool, [swap(30, 0), swap(31, 0), swap(32, 0)], bounds, true)).toBe(3);
    await settle();
    expect(messages.map((m) => (m as { swaps: { id: string }[] }).swaps.map((s) => s.id))).toEqual([
      ['31-0', '30-0'],
      ['32-0', '31-0', '30-0'],
    ]);
    expect(await redis.xlen(swapStreamKey(env, pool))).toBe(3);
  });

  it('raises a Redis error that is not a refused id, after publishing the swaps stored before it', async () => {
    const pool = unique();
    const messages = await listen(pool);
    const bad = { ...swap(21, 0), id: 'x' };
    await expect(publishSwaps(port(), env, pool, [swap(20, 0), bad, swap(22, 0)], bounds)).rejects.toThrow();
    await settle();
    expect(messages.map((m) => (m as { swaps: { id: string }[] }).swaps.map((s) => s.id))).toEqual([['20-0']]);
    // A retry of the whole batch finds the stored swap as a duplicate and publishes the rest once.
    expect(await publishSwaps(port(), env, pool, [swap(20, 0), swap(22, 0)], bounds)).toBe(1);
  });

  const candle = (time: number, close: string) => ({
    interval: '1m' as const,
    time,
    quote: { open: '3', high: '4', low: '2', close },
    volume_token0: '10',
    volume_token1: '30',
    token0_usd: null,
    token1_usd: null,
    usd_coverage: 'none' as const,
    basis: 'swap' as const,
    trades: 2,
  });

  it('stores a candle and publishes it only when its revision is newer', async () => {
    const pool = unique();
    const messages = await listen(pool);
    expect(await publishCandle(port(), env, pool, 5n, candle(60, '3'))).toBe(true);
    expect(await publishCandle(port(), env, pool, 5n, candle(60, '9'))).toBe(false);
    expect(await publishCandle(port(), env, pool, 4n, candle(60, '8'))).toBe(false);
    expect(await publishCandle(port(), env, pool, 6n, candle(60, '4'))).toBe(true);
    await settle();
    expect(messages.map((m) => (m as { candle: { quote: { close: string } } }).candle.quote.close)).toEqual(['3', '4']);
    expect(JSON.parse((await redis.hget(candleKey(env, pool, '1m'), 'json')) as string).quote.close).toBe('4');
  });
});

describe('livePort pipeline on a real Redis', () => {
  it('runs a script and a command in order in one round trip, and a failing call rejects while the others ran', async () => {
    const key = `${env}:pipeline:probe`;
    const answers = await port().pipeline([
      { words: ['SET', key, 'a'] },
      { script: "return redis.call('GET', KEYS[1]) .. ARGV[1]", keys: [key], args: ['b'] },
    ]);
    expect(answers).toEqual(['OK', 'ab']);
    await expect(
      port().pipeline([{ words: ['SET', key, 'c'] }, { script: "return redis.error_reply('no')", keys: [], args: [] }]),
    ).rejects.toThrow('no');
    expect(await redis.get(key)).toBe('c');
  });
});

describe('publishTokenPrices on a real Redis', () => {
  const price = (value: string) => ({ status: 'exact' as const, value, observedAt: 1 });
  it('pushes what a lone call would, a repeat pushes nothing, and a batch of one token is the same call', async () => {
    const prices = new Map([
      ['batch-a', price('1')],
      ['batch-b', price('2')],
      ['batch-c', price('3')],
    ]);
    expect(await publishTokenPrices(port(), env, 7, prices, 2)).toEqual(['batch-a', 'batch-b', 'batch-c']);
    expect(await publishTokenPrices(port(), env, 7, prices, 2)).toEqual([]);
    expect(await publishTokenPrice(port(), env, 'batch-a', 8, price('1'))).toBe(false);
    expect(await publishTokenPrice(port(), env, 'batch-a', 9, price('5'))).toBe(true);
    await expect(publishTokenPrices(port(), env, 1, prices, 0)).rejects.toThrow(RangeError);
  });
});
