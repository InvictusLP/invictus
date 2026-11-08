import { alertRulePageSchema, alertRuleSchema } from '@invictus/contracts';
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

let keys = 0;
const call = (session: Opened, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({
    method,
    url,
    ...(payload && { payload }),
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      ...(method !== 'GET' && { 'idempotency-key': `alert-rule-${++keys}` }),
    },
  });
const delivery = {
  channels: ['inbox'],
  cooldownSeconds: 60,
  quietHours: null,
  digest: 'off',
};
const nearEdge = {
  kind: 'near-edge',
  subject: { type: 'position', id: 'p1' },
  condition: { thresholdPercent: '5' },
  delivery,
};

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({
      ...defaultSettings,
      'api.alerts': { maxRules: 3 },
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

describe('alert rules', () => {
  it('creates, lists, changes by revision and deletes a rule', async () => {
    const a = await openSession(reader, redis, 'did:privy:rules');
    const created = await call(a, 'POST', '/v1/me/alerts', nearEdge);
    expect(created.statusCode).toBe(201);
    const rule = alertRuleSchema.parse(created.json());
    expect(rule).toMatchObject({ kind: 'near-edge', enabled: true, revision: 0, mutedUntil: null, lastFiredAt: null });

    const listed = alertRulePageSchema.parse((await call(a, 'GET', '/v1/me/alerts')).json());
    expect(listed.rules.map((r) => r.id)).toEqual([rule.id]);
    const about = await call(a, 'GET', '/v1/me/alerts?subject=position:p1');
    expect(alertRulePageSchema.parse(about.json()).rules).toHaveLength(1);
    expect(
      alertRulePageSchema.parse((await call(a, 'GET', '/v1/me/alerts?subject=position:other')).json()).rules,
    ).toEqual([]);

    const changed = await call(a, 'PATCH', `/v1/me/alerts/${rule.id}`, {
      revision: 0,
      enabled: false,
      mutedUntil: 4_000_000_000,
      condition: { thresholdPercent: '8' },
    });
    expect(changed.statusCode).toBe(200);
    expect(alertRuleSchema.parse(changed.json())).toMatchObject({
      enabled: false,
      mutedUntil: 4_000_000_000,
      condition: { thresholdPercent: '8' },
      revision: 1,
    });
    const stale = await call(a, 'PATCH', `/v1/me/alerts/${rule.id}`, { revision: 0, enabled: true });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'stale_revision' });
    const unmuted = await call(a, 'PATCH', `/v1/me/alerts/${rule.id}`, { revision: 1, mutedUntil: null });
    expect(alertRuleSchema.parse(unmuted.json())).toMatchObject({ mutedUntil: null, enabled: false, revision: 2 });

    expect((await call(a, 'DELETE', `/v1/me/alerts/${rule.id}`)).statusCode).toBe(204);
    expect((await call(a, 'DELETE', `/v1/me/alerts/${rule.id}`)).statusCode).toBe(404);
    expect((await call(a, 'PATCH', `/v1/me/alerts/${rule.id}`, { revision: 2, enabled: true })).statusCode).toBe(404);
    expect(alertRulePageSchema.parse((await call(a, 'GET', '/v1/me/alerts')).json()).rules).toEqual([]);
    const kept = await owner.query(
      'SELECT enabled, deleted_at IS NOT NULL AS deleted FROM alert.rules WHERE public_id = $1',
      [rule.id],
    );
    expect(kept.rows).toEqual([{ enabled: false, deleted: true }]);
  });

  it('refuses a kind with the wrong subject or condition, with 400, and writes nothing', async () => {
    const a = await openSession(reader, redis, 'did:privy:rules-bad');
    for (const body of [
      { ...nearEdge, subject: { type: 'pool', id: 'x' } },
      { ...nearEdge, subject: null },
      { ...nearEdge, condition: {} },
      { ...nearEdge, condition: { thresholdPercent: '5', levelUsd: '1' } },
      { ...nearEdge, kind: 'new-login', condition: {}, subject: { type: 'wallet', id: 'w' } },
    ])
      expect((await call(a, 'POST', '/v1/me/alerts', body)).statusCode).toBe(400);
    const accountWide = await call(a, 'POST', '/v1/me/alerts', {
      kind: 'new-login',
      subject: null,
      condition: {},
      delivery,
    });
    expect(accountWide.statusCode).toBe(201);
    expect(alertRuleSchema.parse(accountWide.json()).subject).toBeNull();
    expect(
      (await owner.query('SELECT count(*)::int AS n FROM alert.rules WHERE principal_id = $1', [a.principal])).rows[0]
        .n,
    ).toBe(1);
  });

  it('keeps a limit of rules, not counting deleted ones', async () => {
    const a = await openSession(reader, redis, 'did:privy:rules-limit');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(
        alertRuleSchema.parse(
          (await call(a, 'POST', '/v1/me/alerts', { ...nearEdge, subject: { type: 'position', id: `p${i}` } })).json(),
        ).id,
      );
    const over = await call(a, 'POST', '/v1/me/alerts', nearEdge);
    expect(over.statusCode).toBe(409);
    expect(over.json()).toMatchObject({ code: 'rule_limit' });
    await call(a, 'DELETE', `/v1/me/alerts/${ids[0]}`);
    expect((await call(a, 'POST', '/v1/me/alerts', nearEdge)).statusCode).toBe(201);
  });

  it('shows and changes only the account’s own rules', async () => {
    const a = await openSession(reader, redis, 'did:privy:rules-a');
    const b = await openSession(reader, redis, 'did:privy:rules-b');
    const rule = alertRuleSchema.parse((await call(a, 'POST', '/v1/me/alerts', nearEdge)).json());
    expect(alertRulePageSchema.parse((await call(b, 'GET', '/v1/me/alerts')).json()).rules).toEqual([]);
    expect((await call(b, 'PATCH', `/v1/me/alerts/${rule.id}`, { revision: 0, enabled: false })).statusCode).toBe(404);
    expect((await call(b, 'DELETE', `/v1/me/alerts/${rule.id}`)).statusCode).toBe(404);
    expect(alertRulePageSchema.parse((await call(a, 'GET', '/v1/me/alerts')).json()).rules).toHaveLength(1);
  });
});
