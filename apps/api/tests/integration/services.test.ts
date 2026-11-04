import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import type { Env } from '../../src/env.ts';
import { createServices } from '../../src/services.ts';
import { silentLog } from '../fakes/services.ts';

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing server address');
  return address.port;
}

const env = (databasePort: number, redisPort: number) =>
  ({ DATABASE_URL: `postgres://127.0.0.1:${databasePort}/db`, REDIS_URL: `redis://127.0.0.1:${redisPort}` }) as Env;

it('times out a stalled Postgres connection and closes its socket', async () => {
  let socket!: Socket;
  const server = createServer((connected) => {
    socket = connected;
    connected.resume();
  });
  const port = await listen(server);
  const services = createServices(env(port, 1), silentLog);
  services.redis.disconnect();
  expect(services.pool.options.connectionTimeoutMillis).toBeGreaterThan(0);
  services.pool.options.connectionTimeoutMillis = 100;
  try {
    await expect(services.pool.connect()).rejects.toThrow();
    await viWaitForClose(socket);
    expect(services.pool.totalCount).toBe(0);
  } finally {
    await services.pool.end();
    server.close();
  }
});

it('times out a stalled Postgres query and discards the pooled connection', async () => {
  let socket!: Socket;
  const server = createServer((connected) => {
    socket = connected;
    connected.once('data', () => {
      // AuthenticationOk followed by ReadyForQuery; later queries receive no reply.
      connected.write(Buffer.from('5200000008000000005a0000000549', 'hex'));
    });
  });
  const port = await listen(server);
  const services = createServices(env(port, 1), silentLog);
  services.redis.disconnect();
  expect(services.pool.options.statement_timeout).toBe(2000);
  expect(services.pool.options.query_timeout).toBeGreaterThan(0);
  services.pool.options.query_timeout = 100;
  try {
    await expect(services.pool.query('select 1')).rejects.toThrow('Query read timeout');
    await viWaitForClose(socket);
    expect(services.pool.totalCount).toBe(0);
  } finally {
    await services.pool.end();
    server.close();
  }
});

it('times out waiting for an occupied Postgres pool', async () => {
  const server = createServer((connected) => {
    connected.once('data', () => {
      connected.write(Buffer.from('5200000008000000005a0000000549', 'hex'));
    });
  });
  const port = await listen(server);
  const services = createServices(env(port, 1), silentLog);
  services.redis.disconnect();
  services.pool.options.max = 1;
  services.pool.options.connectionTimeoutMillis = 100;
  const client = await services.pool.connect();
  try {
    await expect(services.pool.connect()).rejects.toThrow('timeout exceeded when trying to connect');
  } finally {
    client.release();
    await services.pool.end();
    server.close();
  }
});

it('destroys a Redis connection when an established command stops receiving data', async () => {
  let socket!: Socket;
  const server = createServer((connected) => {
    socket = connected;
    connected.on('data', (data) => {
      const commands = data.toString().match(/\*\d+\r\n/g) ?? [];
      for (const _command of commands) {
        if (data.toString().toLowerCase().includes('info')) {
          const info = 'redis_version:7.0.0\r\nrole:master\r\n';
          connected.write(`$${Buffer.byteLength(info)}\r\n${info}\r\n`);
        } else {
          connected.write('+OK\r\n');
        }
      }
    });
  });
  const port = await listen(server);
  const services = createServices(env(1, port), silentLog);
  expect(services.redis.options.socketTimeout).toBeGreaterThan(0);
  expect(services.redis.options.maxRetriesPerRequest).toBe(1);
  expect(services.redis.options.enableOfflineQueue).toBe(false);
  services.redis.options.socketTimeout = 100;
  services.redis.options.retryStrategy = () => null;
  try {
    await once(services.redis, 'ready');
    socket.removeAllListeners('data');
    socket.resume();
    await expect(services.redis.ping()).rejects.toThrow();
    await viWaitForClose(socket);
  } finally {
    services.redis.disconnect();
    await services.pool.end();
    server.close();
  }
});

async function viWaitForClose(socket: Socket): Promise<void> {
  if (!socket.destroyed) await once(socket, 'close');
}
