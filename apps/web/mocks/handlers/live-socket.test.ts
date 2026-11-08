import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { BUILD_EPOCH } from '../config.ts';
import { createLiveHub } from './live-hub.ts';
import { upgrade } from './pool-live.ts';

const origin = 'http://localhost:3000';
const clients: WebSocket[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

it.each([
  ['oversized payload', Buffer.alloc(4097, 'a')],
  ['invalid UTF-8', Buffer.from([0xff])],
])('contains an %s failure to its connection', async (_name, payload) => {
  const hub = createLiveHub([], () => 'healthy', BUILD_EPOCH);
  const server = createServer();
  servers.push(server);
  server.on('upgrade', (request, socket, head) =>
    upgrade(hub, { origin, now: () => BUILD_EPOCH }, request, socket, head),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  const connect = async () => {
    const client = new WebSocket(`ws://127.0.0.1:${address.port}/v1/live`, { origin });
    clients.push(client);
    const [hello] = await once(client, 'message');
    expect(JSON.parse(hello.toString())).toEqual({ type: 'hello' });
    return client;
  };
  const healthy = await connect();
  const offending = await connect();
  expect(hub.connections.size).toBe(2);
  const closed = once(offending, 'close');
  offending.send(payload, { binary: false });
  await closed;
  await vi.waitFor(() => expect(hub.connections.size).toBe(1));
  const pong = once(healthy, 'pong');
  healthy.ping();
  await pong;
  await connect();
  expect(hub.connections.size).toBe(2);
});
