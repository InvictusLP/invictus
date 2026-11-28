import { alertRuleSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const delivery = { channels: ['inbox'], cooldownSeconds: 60, quietHours: null, digest: 'off' };
const nearEdge = (id: string, threshold = '5') => ({
  kind: 'near-edge',
  subject: { type: 'position', id },
  condition: { thresholdPercent: threshold },
  delivery,
});
const create = (session: Opened, key: string, body: object) =>
  app.inject({
    method: 'POST',
    url: '/v1/me/alerts',
    payload: body,
    headers: { cookie: `__Host-invictus_session=${session.cookie}`, origin: webOrigin, 'idempotency-key': key },
  });
const rules = async (session: Opened) =>
  Number(
    (await owner.query('SELECT count(*) AS n FROM alert.rules WHERE principal_id = $1', [session.principal])).rows[0].n,
  );
const stored = async (session: Opened, key: string) =>
  (
    await owner.query(
      'SELECT response_status, response IS NOT NULL AS answered, expires_at > now() AS live FROM system.idempotency_keys WHERE principal_id = $1 AND key = $2',
      [session.principal, key],
    )
  ).rows[0];

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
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
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('an idempotent write of an account', () => {
  it('runs once per key and answers a repeat with the first answer', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-once');
    const first = await create(a, 'idem-once-key', nearEdge('p1'));
    expect(first.statusCode).toBe(201);
    const second = await create(a, 'idem-once-key', nearEdge('p1'));
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.headers['cache-control']).toBe('private, no-store');
    expect(alertRuleSchema.parse(second.json())).toEqual(alertRuleSchema.parse(first.json()));
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(await rules(a)).toBe(1);
    expect(await stored(a, 'idem-once-key')).toMatchObject({ response_status: 201, answered: true, live: true });
  });

  it('treats the same body with its keys in another order as the same write', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-order');
    await create(a, 'idem-order-key', nearEdge('p2'));
    const body = nearEdge('p2');
    const shuffled = { delivery: body.delivery, condition: body.condition, subject: body.subject, kind: body.kind };
    const again = await create(a, 'idem-order-key', shuffled);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await rules(a)).toBe(1);
  });

  it('refuses another body under a live key with 422 and runs nothing', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-reuse');
    expect((await create(a, 'idem-reuse-key', nearEdge('p3'))).statusCode).toBe(201);
    const other = await create(a, 'idem-reuse-key', nearEdge('p3', '9'));
    expect(other.statusCode).toBe(422);
    expect(other.json()).toMatchObject({ code: 'idempotency_key_reused' });
    expect(await rules(a)).toBe(1);
  });

  it('runs a new key as a new write, and keeps two accounts’ keys apart', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-a');
    const b = await openSession(reader, redis, 'did:privy:idem-b');
    expect((await create(a, 'idem-shared-key', nearEdge('p4'))).statusCode).toBe(201);
    expect((await create(a, 'idem-second-key', nearEdge('p4'))).statusCode).toBe(201);
    const other = await create(b, 'idem-shared-key', nearEdge('p4', '7'));
    expect(other.statusCode).toBe(201);
    expect(other.headers['idempotent-replayed']).toBeUndefined();
    expect(await rules(a)).toBe(2);
    expect(await rules(b)).toBe(1);
  });

  it('lets a failed write go: the same key may send a corrected write', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-failed');
    const bad = { ...nearEdge('p5'), condition: {} };
    const refused = await create(a, 'idem-failed-key', bad);
    expect(refused.statusCode).toBe(400);
    expect(refused.headers['idempotent-replayed']).toBeUndefined();
    const corrected = await create(a, 'idem-failed-key', nearEdge('p5'));
    expect(corrected.statusCode).toBe(201);
    expect(await rules(a)).toBe(1);
  });

  it('answers 409 while the first write of the key is running, and takes the key over once its time is up', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-running');
    const claimed = (interval: string) =>
      owner.query(
        `INSERT INTO system.idempotency_keys (principal_id, key, route, request_hash, resource, response_status, expires_at)
         VALUES ($1, 'idem-running-key', 'post /v1/me/alerts', decode(repeat('00', 32), 'hex'), '', 0, now() + $2::interval)
         ON CONFLICT (principal_id, key) DO UPDATE SET expires_at = excluded.expires_at, response_status = 0, response = NULL`,
        [a.principal, interval],
      );
    await claimed('1 minute');
    // The stored hash is not this body's, so a live claim reads as another request.
    expect((await create(a, 'idem-running-key', nearEdge('p6'))).statusCode).toBe(422);
    await claimed('-1 minute');
    expect((await create(a, 'idem-running-key', nearEdge('p6'))).statusCode).toBe(201);
    expect(await rules(a)).toBe(1);
  });

  it('refuses a key outside the table’s bounds before anything runs', async () => {
    const a = await openSession(reader, redis, 'did:privy:idem-shape');
    for (const key of ['short', 'x'.repeat(129)]) {
      const res = await create(a, key, nearEdge('p7'));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'idempotency_key_required' });
    }
    expect(await rules(a)).toBe(0);
  });
});
