// Parity of the document with the server: every header the OpenAPI document declares on a response is produced by a
// real request, and the list of cached reads is the list of handlers that declare a cache policy.

import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { buildOpenApi, CACHED_READS } from '@invictus/schemas';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished, vi } from 'vitest';
import { built } from '../../src/routes.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { openSession } from '../fakes/session.ts';

let database: TestDatabase;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;
let limited: FastifyInstance;
let shedding: FastifyInstance;

// The limited server spends its one request of an address in the Redis the other test files share, so it has its own.
const THROTTLED = '198.51.100.77';

const server = (settings: Partial<typeof defaultSettings>) =>
  buildServer({
    ...serverBase,
    settings: () => ({ ...defaultSettings, ...settings }),
    kind: 'public',
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  const open = { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } };
  app = await server({ 'api.gate': open });
  limited = await server({ 'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 1, burst: 1 } } });
  shedding = await server({
    'api.gate': open,
    'api.shed': { ...defaultSettings['api.shed'], maxPoolWaiting: -1 },
  });
});

afterAll(async () => {
  await Promise.all([app.close(), limited.close(), shedding.close()]);
  redis.disconnect();
  await reader.end();
  await database.drop();
});

describe('the document and the server agree on cache headers', () => {
  it('lists as cached exactly the reads whose handlers declare a cache policy', () => {
    const declared = Object.entries(built as Record<string, { cache?: unknown }>)
      .filter(([, handler]) => handler.cache !== undefined)
      .map(([id]) => id);
    expect([...declared].sort()).toEqual([...CACHED_READS].sort());
  });

  it('gives a cached read an ETag and a public Cache-Control, and a 304 to its own ETag', async () => {
    // The answer is versioned by a two-second epoch: only the clock is set, to its first and last millisecond.
    const epoch = Math.floor(Date.now() / 2000) * 2000;
    vi.useFakeTimers({ toFake: ['Date'], now: epoch });
    onTestFinished(() => void vi.useRealTimers());
    const first = await app.inject({ method: 'GET', url: '/v1/network' });
    expect(first.statusCode).toBe(200);
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"/);
    expect(first.headers['cache-control']).toMatch(/^public, max-age=\d+, stale-while-revalidate=\d+$/);
    vi.setSystemTime(epoch + 1999);
    const again = await app.inject({ method: 'GET', url: '/v1/network', headers: { 'if-none-match': etag } });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect(again.headers.etag).toBe(etag);
    expect(again.headers['cache-control']).toBe(first.headers['cache-control']);
    vi.setSystemTime(epoch + 2000);
    const next = await app.inject({ method: 'GET', url: '/v1/network', headers: { 'if-none-match': etag } });
    expect(next.statusCode).toBe(200);
    expect(next.headers.etag).toMatch(/^"/);
    expect(next.headers.etag).not.toBe(etag);
  });

  it('marks an account read, a 204 and a problem no-store', async () => {
    const session = await openSession(reader, redis, 'did:privy:headers');
    const cookie = { cookie: `__Host-invictus_session=${session.cookie}` };
    const read = await app.inject({ method: 'GET', url: '/v1/me/positions', headers: cookie });
    expect(read.statusCode).toBe(200);
    expect(read.headers['cache-control']).toBe('private, no-store');
    expect(read.headers.etag).toBeUndefined();
    const ended = await app.inject({
      method: 'DELETE',
      url: '/v1/session',
      headers: { ...cookie, origin: webOrigin },
    });
    expect(ended.statusCode).toBe(204);
    expect(ended.headers['cache-control']).toBe('private, no-store');
    const missing = await app.inject({ method: 'GET', url: '/v1/me/positions' });
    expect(missing.statusCode).toBe(401);
    expect(missing.headers['cache-control']).toBe('no-store');
    expect(missing.headers['content-type']).toContain('application/problem+json');
  });

  it('sends Retry-After with a 429, and with a 503 from the shed', async () => {
    await limited.inject({ method: 'GET', url: '/v1/network', remoteAddress: THROTTLED });
    const refused = await limited.inject({ method: 'GET', url: '/v1/network', remoteAddress: THROTTLED });
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(refused.headers['cache-control']).toBe('no-store');
    const shed = await shedding.inject({ method: 'GET', url: '/v1/network' });
    expect(shed.statusCode).toBe(503);
    expect(Number(shed.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(shed.headers['cache-control']).toBe('no-store');
  });

  it('documents no RateLimit header, because the server sends none', async () => {
    const document = JSON.stringify(buildOpenApi());
    expect(document).not.toMatch(/ratelimit-/i);
    const refused = await limited.inject({ method: 'GET', url: '/v1/network', remoteAddress: THROTTLED });
    expect(Object.keys(refused.headers).some((name) => name.startsWith('ratelimit'))).toBe(false);
  });
});
