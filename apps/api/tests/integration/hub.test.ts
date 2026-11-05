import { randomUUID } from 'node:crypto';
import { poolKey } from '@invictus/contracts/internal';
import { padRevision, publishCandle, publishPoolDelta, publishSwaps, rollbackSwaps } from '@invictus/data';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createHub, type Hub } from '../../src/live/hub.ts';
import type { Watcher } from '../../src/live/tick.ts';
import { defaultSettings } from '../../src/settings.ts';
import { silentLog } from '../fakes/services.ts';

const live = { ...defaultSettings['api.live'], tickMs: 20, releaseAfterMs: 200 };
const redisUrl = () => inject('redisUrl');
let redis: Redis;
const hubs: Hub[] = [];
const rev = (height: number, position = 0) => ((BigInt(height) << 32n) | BigInt(position)).toString();

const profileOf = (poolId: string) => ({ poolId, baseIsToken0: true, decimals0: 18, decimals1: 6, places: 18 });
const hubOf = (pools: Record<string, string> = {}) => {
  const hub = createHub({
    redis: new Redis(redisUrl()),
    env: 'local',
    settings: () => live,
    now: Date.now,
    resolve: async (topic) => (pools[topic] === undefined ? undefined : profileOf(pools[topic])),
    log: silentLog,
  });
  hubs.push(hub);
  return hub;
};

function watcher() {
  const frames: Record<string, unknown>[] = [];
  const w: Watcher = { seq: 0, visible: true, send: (text) => frames.push(JSON.parse(text)) };
  return { w, frames };
}
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition not reached');
};
const publish = (pool: string, height: number, fields: Record<string, string> = { liquidity: '1' }) =>
  publishPoolDelta(
    {
      run: async (script, keys, args) => redis.eval(script, keys.length, ...keys, ...args),
      command: async (words) => redis.call(words[0] as string, ...words.slice(1)),
    },
    'local',
    pool,
    { writer: 'event', rev: rev(height), fields },
  );
const port = {
  run: async (script: string, keys: readonly string[], args: readonly string[]) =>
    redis.eval(script, keys.length, ...keys, ...args),
  command: async (words: readonly string[]) => redis.call(words[0] as string, ...words.slice(1)),
};
const swap = (block: number, index: number, base: string, quote: string) => ({
  id: `${block}-${index}`,
  time: 1_800_000_000 + block,
  amount0: base,
  amount1: quote,
  txHash: `0x${block.toString(16).padStart(64, '0')}`,
  sender: null,
});
const bounds = { length: 100, ttlSeconds: 60 };
const numsub = async (channel: string) => Number(((await redis.pubsub('NUMSUB', channel)) as [string, number])[1]);

beforeAll(() => {
  redis = new Redis(redisUrl());
});
afterAll(async () => {
  await Promise.all(hubs.map((hub) => hub.close()));
  redis.disconnect();
});

describe('live hub on one Redis', () => {
  it('watches revocations while a listener is there and unsubscribes with the last', async () => {
    const hub = hubOf();
    const seen: string[] = [];
    const stop = await hub.watchRevocations({ revoked: (hash) => seen.push(hash), reset: () => undefined });
    expect(await numsub('local:session:revoked')).toBe(1);
    await redis.publish('local:session:revoked', 'abc');
    await until(() => seen.length === 1);
    expect(seen).toEqual(['abc']);
    stop();
    await until(async () => (await numsub('local:session:revoked')) === 0);
  });

  it('delivers a delta published once to watchers of two processes, in order, from a snapshot', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    await publish(pool, 10);
    const [first, second] = [hubOf({ [topic]: pool }), hubOf({ [topic]: pool })];
    const [a, b] = [watcher(), watcher()];
    for (const [hub, { w }] of [
      [first, a],
      [second, b],
    ] as const)
      expect(typeof (await hub.subscribe(topic, '1m', w))).toBe('object');
    for (let height = 11; height <= 15; height += 1) await publish(pool, height);
    await until(() => a.frames.at(-1)?.liquidityRevision === 15 && b.frames.at(-1)?.liquidityRevision === 15);
    for (const { frames } of [a, b]) {
      expect(frames[0]).toMatchObject({ type: 'snapshot', revision: 0, state: { liquidityRevision: 10 } });
      const deltas = frames.slice(1);
      expect(deltas.map((frame) => frame.revision)).toEqual(deltas.map((_, i) => i + 1));
      const seen = deltas.map((frame) => frame.liquidityRevision as number);
      expect(seen).toEqual([...seen].sort((x, y) => x - y));
    }
  });

  it('shows a swap once, from the snapshot and the stream, and a candle in the wire shape', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    await publish(pool, 50);
    await publishSwaps(port, 'local', pool, [swap(1, 0, '-2000000000000000000', '6000000')], bounds);
    const hub = hubOf({ [topic]: pool });
    const { w, frames } = watcher();
    await hub.subscribe(topic, '1m', w);
    expect(frames[0]).toMatchObject({ type: 'snapshot' });
    // The first swap is held by the snapshot; a redelivery of it and a new one go out as one.
    await publishSwaps(
      port,
      'local',
      pool,
      [swap(1, 0, '-2000000000000000000', '6000000'), swap(2, 3, '1000000000000000000', '-2900000')],
      bounds,
    );
    await publishCandle(port, 'local', pool, 9n, {
      interval: '1m',
      time: 1_800_000_000,
      quote: { open: '3', high: '4', low: '2', close: '3.5' },
      volume_token0: '10',
      volume_token1: '30',
      token0_usd: null,
      token1_usd: null,
      usd_coverage: 'none',
      basis: 'swap',
      trades: 2,
    });
    await publishCandle(port, 'local', pool, 8n, {
      interval: '5m',
      time: 1_800_000_000,
      quote: { open: '1', high: '1', low: '1', close: '1' },
      volume_token0: '1',
      volume_token1: '1',
      token0_usd: null,
      token1_usd: null,
      usd_coverage: 'none',
      basis: 'swap',
      trades: 1,
    });
    await until(() => frames.some((frame) => frame.candle) && frames.some((frame) => frame.swaps));
    const swaps = frames.flatMap((frame) => (frame.swaps as { id: string }[] | undefined) ?? []);
    expect(swaps.map((item) => item.id)).toEqual(['2-3']);
    expect(swaps[0]).toMatchObject({
      side: 'sell',
      price: '2.900000000000000000',
      base: '1000000000000000000',
      quote: '2900000',
    });
    const candles = frames.flatMap((frame) => (frame.candle ? [frame.candle] : []));
    expect(candles).toEqual([
      expect.objectContaining({ kind: 'traded', open: '3.000000000000000000', close: '3.500000000000000000' }),
    ]);
  });

  it('gives watchers a snapshot of only the canonical swaps after a reorg trimmed the stream', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    await publish(pool, 60);
    await publishSwaps(
      port,
      'local',
      pool,
      [swap(1, 0, '-1000000000000000000', '3000000'), swap(2, 0, '1000000000000000000', '-2900000')],
      bounds,
    );
    const hub = hubOf({ [topic]: pool });
    const { w, frames } = watcher();
    await hub.subscribe(topic, '1m', w);
    expect(frames[0]).toMatchObject({ state: { swaps: [{ id: '2-0' }, { id: '1-0' }] } });
    await rollbackSwaps(port, 'local', pool, 1, bounds);
    await until(() => frames.some((frame, i) => i > 0 && frame.type === 'snapshot'));
    const after = frames.filter((frame) => frame.type === 'snapshot').at(-1);
    expect(after).toMatchObject({ state: { swaps: [{ id: '1-0' }] } });
    expect(after).toMatchObject({ state: { swaps: { length: 1 } } });
    // The replacement chain's swap under the orphaned id reaches the client.
    await publishSwaps(port, 'local', pool, [swap(2, 0, '2000000000000000000', '-5800000')], bounds);
    await until(() => frames.some((frame) => (frame.swaps as { id: string }[] | undefined)?.[0]?.id === '2-0'));
  });

  it('empties the swaps and the candle of a pool a reorg left with nothing warm', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    await publish(pool, 70);
    await publishSwaps(port, 'local', pool, [swap(1, 0, '-1000000000000000000', '3000000')], bounds);
    const hub = hubOf({ [topic]: pool });
    const { w, frames } = watcher();
    await hub.subscribe(topic, '1m', w);
    await redis.del(poolKey('local', pool));
    await rollbackSwaps(port, 'local', pool, 0, bounds);
    await until(() => frames.some((frame, i) => i > 0 && frame.type === 'snapshot'));
    const after = frames.filter((frame) => frame.type === 'snapshot').at(-1);
    expect(after?.state).toMatchObject({ swaps: [], candle: { kind: 'missing' } });
  });

  it('drops a delta older than the held revision', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    await publish(pool, 20);
    const hub = hubOf({ [topic]: pool });
    const { w, frames } = watcher();
    await hub.subscribe(topic, '1m', w);
    await redis.publish(
      `local:t:pool/${pool}`,
      JSON.stringify({ writer: 'event', rev: rev(19), fields: { liquidity: '9' } }),
    );
    await publish(pool, 21);
    await until(() => frames.length >= 2);
    expect(frames.slice(1).map((frame) => frame.liquidityRevision)).toEqual([21]);
  });

  it('gives a snapshot after the subscriber connection was lost and a delta with it', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    await publish(pool, 30);
    const hub = hubOf({ [topic]: pool });
    const { w, frames } = watcher();
    await hub.subscribe(topic, '1m', w);
    await redis.hset(poolKey('local', pool), 'rev', padRevision(BigInt(rev(35))));
    await redis.call('CLIENT', 'KILL', 'TYPE', 'pubsub');
    await until(() => frames.some((frame, i) => i > 0 && frame.type === 'snapshot'));
    const snapshot = frames.filter((frame) => frame.type === 'snapshot').at(-1);
    expect(snapshot).toMatchObject({ revision: 0, state: { liquidityRevision: 35 } });
  });

  it('answers not_found for an unknown topic and unavailable for a pool with no warm state', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    const hub = hubOf({ [topic]: pool });
    expect(await hub.subscribe('pool/base/uniswap/v3/base/none', '1m', watcher().w)).toBe('not_found');
    expect(await hub.subscribe(topic, '1m', watcher().w)).toBe('unavailable');
  });

  it('releases the Redis subscription after the last watcher left, and keeps it when one returns in time', async () => {
    const pool = randomUUID();
    const topic = `pool/base/uniswap/v3/base/${pool}`;
    const channel = `local:t:pool/${pool}`;
    await publish(pool, 40);
    const hub = hubOf({ [topic]: pool });
    const first = await hub.subscribe(topic, '1m', watcher().w);
    if (typeof first === 'string') throw new Error(first);
    expect(await numsub(channel)).toBe(1);
    first.release();
    const again = await hub.subscribe(topic, '1m', watcher().w);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await numsub(channel)).toBe(1);
    if (typeof again === 'string') throw new Error(again);
    again.release();
    await until(async () => (await numsub(channel)) === 0);
    expect(hub.subscriptions()).toBe(0);
  });
});
