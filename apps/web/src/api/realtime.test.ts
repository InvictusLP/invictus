import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CANDLE_INTERVALS, type LiveDelta, type LiveSnapshot } from '@invictus/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket as SocketClient } from 'ws';
import { createLiveHub, type LiveHub } from '../../mocks/handlers/live-hub.ts';
import { upgrade } from '../../mocks/handlers/pool-live.ts';
import { createMockRuntime } from '../../mocks/runtime.ts';
import { createLiveClient, liveSocketUrl, webSocketTransport } from './realtime.ts';

// The live client against the mock hub, over a real WebSocket: the same frames the API sends.
const ORIGIN = 'http://localhost:3000';
const runtime = createMockRuntime({ scenario: 'healthy' });
const pool = runtime.market[0];
if (!pool) throw new Error('the mock market is empty');
const { chain, protocol, variant, deployment, poolKey } = pool.identity;
const topic = `pool/${[chain, protocol, variant, deployment, poolKey.value].join('/')}`;
const interval = CANDLE_INTERVALS[0];

let server: Server;
let hub: LiveHub;
let url: string;
beforeEach(async () => {
  hub = createLiveHub(runtime.market, () => runtime.scenario, runtime.epoch);
  server = createServer();
  server.on('upgrade', (request, socket, head) =>
    upgrade(hub, { origin: ORIGIN, now: () => Math.floor(runtime.now()) }, request, socket, head),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1/live`;
});
afterEach(async () => {
  for (const connection of hub.connections.values()) connection.end();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const timers = {
  set: (run: () => void, ms: number) => Number(setTimeout(run, ms)),
  clear: (id: number) => clearTimeout(id),
};
const client = (origin = ORIGIN) =>
  createLiveClient(
    webSocketTransport(url, (address) => new SocketClient(address, { origin }) as unknown as WebSocket),
    timers,
  );
const until = async (done: () => boolean) => {
  for (let tries = 0; tries < 200 && !done(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(done()).toBe(true);
};

describe('live client over a WebSocket', () => {
  it('gets a snapshot, then the next delta', async () => {
    const live = client();
    const snapshots: LiveSnapshot[] = [];
    const deltas: LiveDelta[] = [];
    const stop = live.subscribe(
      topic,
      { interval, screen: 'workstation' },
      { onSnapshot: (message) => snapshots.push(message), onDelta: (message) => deltas.push(message) },
    );
    await until(() => snapshots.length === 1);
    expect(live.status()).toBe('live');
    expect(snapshots[0]?.revision).toBe(1);
    const asOf = snapshots[0]?.asOf ?? 0;
    for (let at = asOf + 1; deltas.length === 0 && at < asOf + 600; at += 1) {
      hub.tick(at);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await until(() => deltas.length > 0);
    expect(deltas[0]?.revision).toBe(2);
    stop();
  });

  it('is refused from another origin, and the client sees the connection end', async () => {
    const live = client('https://evil.example');
    live.subscribe(
      topic,
      { interval, screen: 'workstation' },
      { onSnapshot: () => undefined, onDelta: () => undefined },
    );
    await until(() => live.status() === 'disconnected');
    expect(hub.connections.size).toBe(0);
  });

  it('closes the socket on a frame that is not a client message', async () => {
    const socket = new SocketClient(url, { origin: ORIGIN });
    await new Promise((resolve) => socket.once('open', resolve));
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    socket.send(JSON.stringify({ type: 'subscribe', topic: 'not a topic' }));
    expect(await closed).toBe(1008);
  });
});

describe('liveSocketUrl', () => {
  it('turns the API origin into its WebSocket address, or uses the page itself', () => {
    const page = { protocol: 'https:', host: 'app.example' };
    expect(liveSocketUrl('https://api.example/', page)).toBe('wss://api.example/v1/live');
    expect(liveSocketUrl('http://localhost:3101', page)).toBe('ws://localhost:3101/v1/live');
    expect(liveSocketUrl('', page)).toBe('wss://app.example/v1/live');
  });
});
