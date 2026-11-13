import { operations } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { openSession } from '../fakes/session.ts';

let database: TestDatabase;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({
      ...defaultSettings,
      'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
    }),
    kind: 'public' as const,
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await reader.end();
  await database.drop();
});

// An id that is well formed for any path parameter the registry names, so nothing is refused for its shape first.
const urlOf = (path: string) => path.replace(/\{[^}]+\}/g, '00000000-0000-7000-8000-000000000000');
const sessionOnly = operations.filter((operation) => operation.auth === 'session');

describe('the first wall: every session operation needs a session of the account', () => {
  it('has operations to check', () => {
    expect(sessionOnly.length).toBeGreaterThan(20);
  });

  it.each(sessionOnly.map((operation) => [operation.operationId, operation] as const))(
    '%s is 401 with no session cookie and with one that was never opened',
    async (_id, operation) => {
      const write = operation.method !== 'get';
      for (const cookie of [undefined, 'never-opened-session-cookie-value-0123456789']) {
        const res = await app.inject({
          method: operation.method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE',
          url: urlOf(operation.path),
          headers: {
            ...(cookie === undefined ? {} : { cookie: `__Host-invictus_session=${cookie}` }),
            ...(write
              ? { origin: webOrigin, 'idempotency-key': 'authorization-sweep', 'content-type': 'application/json' }
              : {}),
          },
          ...(write ? { payload: '{}' } : {}),
        });
        expect(res.statusCode, `${operation.operationId} ${cookie ?? 'no cookie'}`).toBe(401);
      }
    },
  );

  it('does not answer a session of another account with that account’s data: a session derives its own principal', async () => {
    const a = await openSession(reader, redis, 'did:privy:authz-a');
    const b = await openSession(reader, redis, 'did:privy:authz-b');
    const me = async (cookie: string) =>
      (
        await app.inject({ method: 'GET', url: '/v1/me', headers: { cookie: `__Host-invictus_session=${cookie}` } })
      ).json<{ id?: string }>();
    expect((await me(a.cookie)).id).not.toBe((await me(b.cookie)).id);
  });
});
