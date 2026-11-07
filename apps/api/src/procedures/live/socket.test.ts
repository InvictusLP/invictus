import type { AddressInfo } from 'node:net';
import cookie from '@fastify/cookie';
import { type ContractOperation, operations } from '@invictus/contracts';
import { systemClock } from '@invictus/observability';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { fakeServices, serverBase, silentLog } from '../../../tests/fakes/services.ts';
import type { Hub } from '../../live/hub.ts';
import { buildServer } from '../../server.ts';
import { type ApiSettings, defaultSettings } from '../../settings.ts';
import { registerLive } from './socket.ts';

const topic = 'pool/base/uniswap/v3/base/0x4c36388be6f416a29c8d8eee81c771ce6be14b18';
const servers: { close: () => Promise<unknown> }[] = [];
const sockets: WebSocket[] = [];

async function start(live: Partial<ApiSettings['api.live']> = {}) {
  const settings = (): ApiSettings => ({ ...defaultSettings, 'api.live': { ...defaultSettings['api.live'], ...live } });
  const app = await buildServer({
    kind: 'public',
    services: fakeServices(),
    log: silentLog,
    lifecycle: { draining: false },
    ...serverBase,
    settings,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  servers.push(app);
  const url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1/live`;
  return {
    app,
    open: (options: { origin?: string; autoPong?: boolean } = {}) => {
      const socket = new WebSocket(url, {
        origin: options.origin ?? serverBase.webOrigin,
        autoPong: options.autoPong ?? true,
      });
      sockets.push(socket);
      return socket;
    },
  };
}

const next = <T>(socket: WebSocket, event: string) =>
  new Promise<T>((resolve) => socket.once(event, (...args: unknown[]) => resolve(args as T)));
const closed = (socket: WebSocket) => next<[number, Buffer]>(socket, 'close').then(([code]) => code);
const message = (socket: WebSocket) =>
  next<[Buffer]>(socket, 'message').then(([data]) => JSON.parse(data.toString()) as unknown);

afterEach(async () => {
  for (const socket of sockets.splice(0)) if (socket.readyState === WebSocket.OPEN) socket.terminate();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('live socket', () => {
  it('says hello to a socket opened from the web origin', async () => {
    const { open } = await start();
    expect(await message(open())).toEqual({ type: 'hello' });
  });

  it('refuses an upgrade from a foreign or missing origin', async () => {
    const { open } = await start();
    const [, response] = await next<[unknown, { statusCode: number }]>(
      open({ origin: 'https://evil.test' }),
      'unexpected-response',
    );
    expect(response.statusCode).toBe(403);
  });

  it('answers a resync of a topic it does not hold with an error, and closes 1008 on an invalid frame', async () => {
    const { open } = await start();
    const socket = open();
    await message(socket);
    socket.send(JSON.stringify({ type: 'resync', topic }));
    expect(await message(socket)).toMatchObject({ type: 'error', topic, code: 'not_subscribed' });
    socket.send('{');
    expect(await closed(socket)).toBe(1008);
  });

  it('closes a frame over the byte bound without reading it', async () => {
    const { open } = await start({ maxFrameBytes: 256 });
    const socket = open();
    await message(socket);
    socket.send('x'.repeat(257));
    expect(await closed(socket)).toBe(1009);
  });

  it('caps the sockets of one caller', async () => {
    const { open } = await start({ maxSocketsPerCaller: 1 });
    const first = open();
    await message(first);
    expect(await closed(open())).toBe(1008);
    expect(first.readyState).toBe(WebSocket.OPEN);
  });

  it('closes 1013 a socket past the process-wide cap, whoever holds the others', async () => {
    const { open } = await start({ maxSockets: 1, maxSocketsPerCaller: 5 });
    const first = open();
    await message(first);
    expect(await closed(open())).toBe(1013);
    expect(first.readyState).toBe(WebSocket.OPEN);
    first.close();
    await closed(first);
    expect(await message(open())).toEqual({ type: 'hello' });
  });

  it('closes a peer that stops answering pings', async () => {
    const { open } = await start({ pingIntervalMs: 100 });
    const socket = open({ autoPong: false });
    expect(await closed(socket)).toBe(1006);
  });

  it('keeps a peer that answers pings', async () => {
    const { open } = await start({ pingIntervalMs: 100, maxLifeMs: 60_000 });
    const socket = open();
    await message(socket);
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('closes every socket with 1001 when the server stops', async () => {
    const { app, open } = await start();
    const socket = open();
    await message(socket);
    const code = closed(socket);
    await app.close();
    expect(await code).toBe(1001);
  });
});

describe('live socket session check', () => {
  async function signedIn(hub: Partial<Record<'isRevoked' | 'watchRevocations', unknown>>) {
    const app = Fastify({ loggerInstance: silentLog });
    await app.register(cookie);
    app.decorateRequest('caller', null as never);
    app.addHook('onRequest', async (request) => {
      request.caller = { kind: 'session', principal: 'p', touch: false };
    });
    await registerLive(app, {
      operation: operations.find(({ operationId }) => operationId === 'streamLiveEvents') as ContractOperation,
      webOrigin: serverBase.webOrigin,
      settings: () => defaultSettings['api.live'],
      clock: systemClock,
      hub: { close: async () => undefined, ...hub } as unknown as Hub,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    servers.push(app);
    const socket = new WebSocket(`ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1/live`, {
      origin: serverBase.webOrigin,
      headers: { cookie: '__Host-invictus_session=abc' },
    });
    sockets.push(socket);
    return socket;
  }

  it('closes a signed-in socket 1013 when the revocation check fails, so the client is checked again', async () => {
    const socket = await signedIn({
      isRevoked: async () => {
        throw new Error('redis down');
      },
      watchRevocations: async () => () => undefined,
    });
    expect(await closed(socket)).toBe(1013);
  });

  it('closes a signed-in socket 1013 when the revocation subscription fails', async () => {
    const socket = await signedIn({
      isRevoked: async () => false,
      watchRevocations: async () => {
        throw new Error('subscribe failed');
      },
    });
    expect(await closed(socket)).toBe(1013);
  });

  it('reads the tombstone only after the revocation subscription is in place', async () => {
    const order: string[] = [];
    const socket = await signedIn({
      watchRevocations: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        order.push('subscribed');
        return () => undefined;
      },
      isRevoked: async () => {
        order.push('read');
        return true;
      },
    });
    expect(await closed(socket)).toBe(1008);
    expect(order).toEqual(['subscribed', 'read']);
  });
});
