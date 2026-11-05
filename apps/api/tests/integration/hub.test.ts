import { randomUUID } from 'node:crypto';
import { poolKey } from '@invictus/contracts/internal';
import { padRevision, publishPoolDelta } from '@invictus/data';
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

const hubOf = (pools: Record<string, string> = {}) => {
  const hub = createHub({
    redis: new Redis(redisUrl()),
    env: 'local',
    settings: () => live,
    now: Date.now,
    resolve: async (topic) => pools[topic],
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
