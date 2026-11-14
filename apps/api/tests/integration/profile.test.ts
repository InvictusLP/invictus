import { randomUUID } from 'node:crypto';
import { accountSchema, handleCheckSchema, profileSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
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

const consents = [
  { kind: 'terms', version: '2', url: '/legal/terms' },
  { kind: 'risk', version: '1', url: '/legal/risk' },
] as const;
const DAY = 86_400;

const call = (session: Opened, method: 'GET' | 'POST', url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      ...(method === 'GET' ? {} : { origin: webOrigin, 'idempotency-key': randomUUID() }),
    },
    ...(body === undefined ? {} : { payload: body as object }),
  });
const claim = (session: Opened, username: string) => call(session, 'POST', '/v1/me/profile/username', { username });
const check = (session: Opened, kind: string, value: string) =>
  call(session, 'GET', `/v1/me/handles/check?kind=${kind}&value=${encodeURIComponent(value)}`);
const rows = async (sql: string, ...values: unknown[]) => (await owner.query(sql, values)).rows;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({ ...defaultSettings, 'api.account': { open: true, consents: [...consents] } }),
    kind: 'public',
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

describe('acceptConsent', () => {
  it('records the acceptance once and answers the account with what is still required', async () => {
    const a = await openSession(reader, redis, 'did:privy:consent');
    const body = { kind: 'terms', version: '2' };
    for (const _ of [1, 2]) {
      const res = await call(a, 'POST', '/v1/me/consents', body);
      expect(res.statusCode).toBe(200);
      const account = accountSchema.parse(res.json());
      expect(account.consents.map((c) => [c.kind, c.version])).toEqual([['terms', '2']]);
      expect(account.requiredConsents.map((c) => c.kind)).toEqual(['risk']);
    }
    expect(await rows('SELECT 1 FROM users.consents WHERE principal_id = $1', a.principal)).toHaveLength(1);
    // The repeat wrote no row, so one acceptance leaves one record, with the address.
    expect(
      await rows(
        `SELECT l.action, l.subject, l.details, i.audit_id IS NOT NULL AS has_ip
         FROM audit.log l LEFT JOIN audit.ips i ON i.audit_id = l.id WHERE l.actor_id = $1`,
        a.principal,
      ),
    ).toEqual([{ action: 'consent_accept', subject: 'terms', details: { version: '2' }, has_ip: true }]);
  });

  it('records concurrent acceptances of the same text once', async () => {
    const a = await openSession(reader, redis, 'did:privy:consent-race');
    const results = await Promise.all(
      Array.from({ length: 8 }, () => call(a, 'POST', '/v1/me/consents', { kind: 'terms', version: '2' })),
    );
    expect(results.map((res) => res.statusCode)).toEqual(Array(8).fill(200));
    expect(
      await rows('SELECT 1 FROM users.consents WHERE principal_id = $1 AND withdrawn_at IS NULL', a.principal),
    ).toHaveLength(1);
    await expect(
      owner.query("INSERT INTO users.consents (principal_id, kind, text_version) VALUES ($1, 'terms', '2')", [
        a.principal,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('accepts again a text whose earlier acceptance was withdrawn', async () => {
    const a = await openSession(reader, redis, 'did:privy:withdrawn');
    await owner.query(
      "INSERT INTO users.consents (principal_id, kind, text_version, withdrawn_at) VALUES ($1, 'risk', '1', now())",
      [a.principal],
    );
    expect((await call(a, 'POST', '/v1/me/consents', { kind: 'risk', version: '1' })).statusCode).toBe(200);
    expect(
      await rows('SELECT 1 FROM users.consents WHERE principal_id = $1 AND withdrawn_at IS NULL', a.principal),
    ).toHaveLength(1);
  });

  it.each([
    { kind: 'terms', version: '1' },
    { kind: 'risk', version: '2' },
  ])('refuses $kind version $version, which is not a current text, and writes nothing', async (body) => {
    const a = await openSession(reader, redis, `did:privy:old-${body.kind}`);
    const res = await call(a, 'POST', '/v1/me/consents', body);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('unknown_consent');
    expect(await rows('SELECT 1 FROM users.consents WHERE principal_id = $1', a.principal)).toHaveLength(0);
  });

  it('is refused without a session', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/me/consents',
      headers: { origin: webOrigin, 'idempotency-key': randomUUID() },
      payload: { kind: 'terms', version: '2' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('username', () => {
  it('starts empty, is claimed, and cannot change for 30 days', async () => {
    const a = await openSession(reader, redis, 'did:privy:name-a');
    expect(profileSchema.parse((await call(a, 'GET', '/v1/me/profile')).json())).toEqual({
      username: null,
      usernameChangeableAt: null,
    });
    const claimed = await claim(a, 'lp_maxi');
    expect(claimed.statusCode).toBe(200);
    const profile = profileSchema.parse(claimed.json());
    expect(profile.username).toBe('lp_maxi');
    const now = Math.floor(Date.now() / 1000);
    expect(profile.usernameChangeableAt).toBeGreaterThan(now + 30 * DAY - 10);
    expect(profile.usernameChangeableAt).toBeLessThanOrEqual(now + 30 * DAY + 10);
    expect(profileSchema.parse((await call(a, 'GET', '/v1/me/profile')).json())).toEqual(profile);
    const second = await claim(a, 'lp_other');
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('change_cooldown');
    const account = accountSchema.parse((await call(a, 'GET', '/v1/me')).json());
    expect(account.username).toBe('lp_maxi');
  });

  it('claiming the name already held changes nothing and leaves the cooldown running', async () => {
    const a = await openSession(reader, redis, 'did:privy:name-same');
    const first = profileSchema.parse((await claim(a, 'same_name')).json());
    const again = await claim(a, 'same_name');
    expect(again.statusCode).toBe(200);
    expect(profileSchema.parse(again.json())).toEqual(first);
  });

  it('changes after the cooldown and frees the old name for another account', async () => {
    const a = await openSession(reader, redis, 'did:privy:name-change');
    const b = await openSession(reader, redis, 'did:privy:name-after');
    await claim(a, 'first_name');
    await owner.query("UPDATE users.principals SET username_set_at = now() - interval '31 days' WHERE id = $1", [
      a.principal,
    ]);
    const changed = await claim(a, 'second_name');
    expect(changed.statusCode).toBe(200);
    expect(profileSchema.parse(changed.json()).username).toBe('second_name');
    expect((await claim(b, 'first_name')).statusCode).toBe(200);
  });

  it('refuses a name another account holds, a reserved one and a malformed one', async () => {
    const a = await openSession(reader, redis, 'did:privy:name-holder');
    const b = await openSession(reader, redis, 'did:privy:name-late');
    await claim(a, 'the_holder');
    const taken = await claim(b, 'the_holder');
    expect([taken.statusCode, taken.json().code]).toEqual([409, 'taken']);
    const reserved = await claim(b, 'admin');
    expect([reserved.statusCode, reserved.json().code]).toEqual([409, 'reserved']);
    for (const bad of ['ab', 'UPPER_case', 'has space', 'x'.repeat(21)]) {
      expect((await claim(b, bad)).statusCode).toBe(400);
    }
    expect(profileSchema.parse((await call(b, 'GET', '/v1/me/profile')).json()).username).toBeNull();
  });

  it('serializes simultaneous claims by the same principal through the cooldown check', async () => {
    const a = await openSession(reader, redis, 'did:privy:same-principal-race');
    const blocker = await owner.connect();
    let pending: ReturnType<typeof claim>[] = [];
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM users.principals WHERE id = $1 FOR UPDATE', [a.principal]);
      pending = [claim(a, 'race_first'), claim(a, 'race_second')];
      // Both requests have reached the locked row before either can write: a write first claims its idempotency key,
      // whose foreign key to the principal waits on the same lock.
      await vi.waitFor(async () => {
        const blocked = await rows(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND (query LIKE '%users.principals%' OR query LIKE '%system.idempotency_keys%')`,
        );
        expect(blocked).toHaveLength(2);
      });
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    const results = await Promise.all(pending);
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(results.find((res) => res.statusCode === 409)?.json().code).toBe('change_cooldown');
    const winner = results.find((res) => res.statusCode === 200);
    expect(await rows('SELECT username FROM users.principals WHERE id = $1', a.principal)).toEqual([
      { username: profileSchema.parse(winner?.json()).username },
    ]);
  });

  it('lets one of two simultaneous claims of a name win', async () => {
    const [a, b] = await Promise.all([
      openSession(reader, redis, 'did:privy:race-a'),
      openSession(reader, redis, 'did:privy:race-b'),
    ]);
    const results = await Promise.all([claim(a, 'raced_name'), claim(b, 'raced_name')]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await rows("SELECT 1 FROM users.principals WHERE username = 'raced_name'")).toHaveLength(1);
  });
});

describe('checkHandle', () => {
  it('says what a claim would meet, for usernames and referral codes', async () => {
    const a = await openSession(reader, redis, 'did:privy:check-a');
    const b = await openSession(reader, redis, 'did:privy:check-b');
    await claim(a, 'checked_name');
    await owner.query("UPDATE users.principals SET referral_code = 'CheckCode', code_set_at = now() WHERE id = $1", [
      a.principal,
    ]);
    const state = async (session: Opened, kind: string, value: string) =>
      handleCheckSchema.parse((await check(session, kind, value)).json()).state;
    expect(await state(b, 'username', 'free_name')).toBe('available');
    expect(await state(a, 'username', 'checked_name')).toBe('yours');
    expect(await state(b, 'username', 'checked_name')).toBe('taken');
    expect(await state(b, 'username', 'admin')).toBe('reserved');
    expect(await state(b, 'username', 'Bad Name')).toBe('invalid');
    expect(await state(b, 'code', 'FreeCode')).toBe('available');
    expect(await state(a, 'code', 'checkcode')).toBe('yours');
    expect(await state(b, 'code', 'CHECKCODE')).toBe('taken');
    expect(await state(b, 'code', 'no')).toBe('invalid');
    expect(await state(b, 'code', 'Invictus')).toBe('reserved');
  });

  it('holds nothing back: checking writes no row', async () => {
    const a = await openSession(reader, redis, 'did:privy:check-holds');
    await check(a, 'username', 'unclaimed_name');
    expect(await rows('SELECT username FROM users.principals WHERE id = $1', a.principal)).toEqual([
      { username: null },
    ]);
  });
});
