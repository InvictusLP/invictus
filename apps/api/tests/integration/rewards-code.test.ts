import { randomUUID } from 'node:crypto';
import { referralCodeClaimSchema } from '@invictus/contracts';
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
const claim = (session: Opened, code: string) => call(session, 'POST', '/v1/me/rewards/code', { code });
const rows = async (sql: string, ...values: unknown[]) => (await owner.query(sql, values)).rows;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({ ...defaultSettings, 'api.account': { open: true, consents: [] } }),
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

describe('claimReferralCode', () => {
  it('claims a code with its link, and holds it for 30 days', async () => {
    const a = await openSession(reader, redis, 'did:privy:code');
    const res = await claim(a, 'LpMaxi7');
    expect(res.statusCode, res.body).toBe(200);
    const claimed = referralCodeClaimSchema.parse(res.json());
    expect(claimed).toMatchObject({ code: 'LpMaxi7', link: `${webOrigin}/@LpMaxi7` });
    expect(claimed.changeableAt).toBeGreaterThan(Date.now() / 1000 + 29 * DAY);
    const second = await claim(a, 'Other77');
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ code: 'change_cooldown' });
    expect(await rows('SELECT referral_code FROM users.principals WHERE id = $1', a.principal)).toEqual([
      { referral_code: 'LpMaxi7' },
    ]);
  });

  it('answers the held code unchanged when it is claimed again in another case', async () => {
    const a = await openSession(reader, redis, 'did:privy:code-same');
    const first = referralCodeClaimSchema.parse((await claim(a, 'SameCode')).json());
    const again = await claim(a, 'samecode');
    expect(again.statusCode).toBe(200);
    expect(referralCodeClaimSchema.parse(again.json())).toEqual(first);
  });

  it('refuses a code another account holds, in any case, and a kept one', async () => {
    const a = await openSession(reader, redis, 'did:privy:code-a');
    const b = await openSession(reader, redis, 'did:privy:code-b');
    expect((await claim(a, 'Firstcome')).statusCode).toBe(200);
    const taken = await claim(b, 'FIRSTCOME');
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ code: 'taken' });
    await owner.query("INSERT INTO users.reserved_handles (name, kind) VALUES ('keptcode', 'code')");
    const kept = await claim(b, 'KeptCode');
    expect(kept.statusCode).toBe(409);
    expect(kept.json()).toMatchObject({ code: 'reserved' });
    expect(await rows('SELECT referral_code FROM users.principals WHERE id = $1', b.principal)).toEqual([
      { referral_code: null },
    ]);
  });

  it('refuses a code outside its syntax before it reaches the database', async () => {
    const a = await openSession(reader, redis, 'did:privy:code-syntax');
    expect((await claim(a, 'no')).statusCode).toBe(400);
    expect((await claim(a, 'has space')).statusCode).toBe(400);
  });
});
