import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { sessionRevokedChannel } from '@invictus/contracts/internal';
import { publishPoolDelta } from '@invictus/data';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WebSocket } from 'ws';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

const live = { tickMs: 20 };
const COOKIE = '__Host-invictus_session';
let redis: Redis;
const closers: (() => Promise<unknown>)[] = [];
beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
});
afterAll(async () => {
  for (const close of closers) await close();
  redis.disconnect();
});

const rev = (height: number) => ((BigInt(height) << 32n) | 0n).toString();
const sockets: WebSocket[] = [];

async function start(poolId: string) {
  const services = {
    pool: {
      waitingCount: 0,
      query: async () => ({
        rows: [{ pool_id: poolId, created_at: null, base_is_token0: true, decimals0: 18, decimals1: 6 }],
      }),
    },
    redis: new Redis(inject('redisUrl')),
    ping: async () => true,
    readSettings: async () => [],
    close: async () => undefined,
  } as unknown as Services;
  const app = await buildServer({
    kind: 'public',
    services,
    log: silentLog,
    lifecycle: { draining: false },
    ...serverBase,
    env: 'local',
    settings: () => ({
      ...serverBase.settings(),
      'api.live': { ...serverBase.settings()['api.live'], ...live },
    }),
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  closers.push(() => app.close().then(() => services.redis.disconnect()));
  const url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1/live`;
  return (cookie?: string) => {
    const socket = new WebSocket(url, {
      origin: serverBase.webOrigin,
      ...(cookie ? { headers: { cookie: `${COOKIE}=${cookie}` } } : {}),
    });
    const frames: Record<string, unknown>[] = [];
    socket.on('message', (data) => frames.push(JSON.parse(data.toString())));
    const closed = new Promise<number>((resolve) => socket.on('close', resolve));
    sockets.push(socket);
    return { socket, frames, closed };
  };
}
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await check()); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  if (!(await check())) throw new Error('condition not reached');
};
const port = {
  run: async (script: string, keys: readonly string[], args: readonly string[]) =>
    redis.eval(script, keys.length, ...keys, ...args),
  command: async (words: readonly string[]) => redis.call(words[0] as string, ...words.slice(1)),
};

describe('live socket on a real Redis', () => {
  it('subscribes to a pool, gets its snapshot and then a delta', async () => {
    const poolId = randomUUID();
    await publishPoolDelta(port, 'local', poolId, { writer: 'event', rev: rev(5), fields: { liquidity: '1' } });
    const open = await start(poolId);
    const { socket, frames } = open();
    await until(() => frames.length === 1);
    const topic = 'pool/base/uniswap/v3/base/0x4c36388be6f416a29c8d8eee81c771ce6be14b18';
    socket.send(JSON.stringify({ type: 'subscribe', topic, interval: '1m', screen: 'workstation', visible: true }));
    await until(() => frames.some((frame) => frame.type === 'snapshot'));
    await publishPoolDelta(port, 'local', poolId, { writer: 'event', rev: rev(6), fields: { liquidity: '2' } });
    await until(() => frames.some((frame) => frame.type === 'delta'));
    expect(frames.find((frame) => frame.type === 'delta')).toMatchObject({ topic, revision: 1, liquidityRevision: 6 });
    socket.send(
      JSON.stringify({
        type: 'subscribe',
        topic: 'pool/base/uniswap/v3/base/0xnot',
        interval: '1m',
        screen: 'workstation',
        visible: true,
      }),
    );
    await until(() => frames.some((frame) => frame.type === 'error'));
  });

  it('closes the sockets of a session when it is revoked', async () => {
    const poolId = randomUUID();
    const cookie = randomUUID();
    const hash = createHash('sha256').update(cookie).digest('hex');
    const now = Date.now();
    await redis.hset(`local:session:${hash}`, { principal: 'p1', created_ms: now, seen_ms: now });
    const open = await start(poolId);
    const { frames, closed } = open(cookie);
    await until(() => frames.length === 1);
    const channel = sessionRevokedChannel('local');
    await until(async () => Number(((await redis.pubsub('NUMSUB', channel)) as [string, number])[1]) >= 1);
    await redis.publish(channel, hash);
    expect(await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5000, 'timeout'))])).toBe(1008);
    // The last signed-in socket is gone, so the process stops watching.
    await until(async () => Number(((await redis.pubsub('NUMSUB', channel)) as [string, number])[1]) === 0);
  });
});
