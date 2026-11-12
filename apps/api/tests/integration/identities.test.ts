import { accountSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { AccessTokenError } from '@invictus/wallets';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { VendorLogin } from '../../src/auth/identity-directory.ts';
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
let bare: FastifyInstance;

/** What the vendor says each Privy user has linked; a token is its user's id, `bad` is refused. */
const vendor = new Map<string, VendorLogin[]>();
let down = false;
const directory = {
  listLogins: async (user: string) => {
    if (down) throw new Error('vendor user unavailable');
    return vendor.get(user) ?? [];
  },
};
const signIn = {
  verifyAccessToken: async (token: string) => {
    if (token === 'bad') throw new AccessTokenError('invalid');
    return { userId: token, expiresAt: Date.now() / 1000 + 60 };
  },
  verifyTurnstile: async () => true,
};

let keys = 0;
const sync = (session: Opened, privyToken: string, server = app) =>
  server.inject({
    method: 'POST',
    url: '/v1/me/identities',
    payload: { privyToken },
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      'idempotency-key': `identities-${++keys}`,
    },
  });
const rows = async (principal: string) =>
  (
    await owner.query<{ provider: string; subject: string; live: boolean }>(
      'SELECT provider, subject, unlinked_at IS NULL AS live FROM users.identities WHERE principal_id = $1 ORDER BY provider, subject',
      [principal],
    )
  ).rows;
const audited = async (action: string) =>
  Number((await owner.query('SELECT count(*) FROM audit.log WHERE action = $1', [action])).rows[0]?.count);

const options = (extra: object) => ({
  ...serverBase,
  settings: () => ({
    ...defaultSettings,
    'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
  }),
  kind: 'public' as const,
  services: { pool: reader, redis, ping: async () => true } as unknown as Services,
  log: silentLog,
  lifecycle: { draining: false },
  ...extra,
});

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer(options({ identityDirectory: directory, signIn }));
  bare = await buildServer(options({ signIn }));
});

afterAll(async () => {
  await Promise.all([app.close(), bare.close()]);
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('syncIdentities', () => {
  it('links what the vendor lists, unlinks what it dropped, audits each and changes nothing on a repeat', async () => {
    const a = await openSession(reader, redis, 'did:privy:sync');
    vendor.set('did:privy:sync', [
      { provider: 'google', subject: 'g-1' },
      { provider: 'wallet', subject: '0xabc' },
    ]);
    const res = await sync(a, 'did:privy:sync');
    expect(res.statusCode).toBe(200);
    expect(accountSchema.parse(res.json()).identities.map((identity) => identity.method)).toEqual(['google', 'wallet']);
    expect(await audited('identity_link')).toBe(2);

    vendor.set('did:privy:sync', [{ provider: 'google', subject: 'g-1' }]);
    const after = await sync(a, 'did:privy:sync');
    expect(accountSchema.parse(after.json()).identities.map((identity) => identity.method)).toEqual(['google']);
    expect(await rows(a.principal)).toEqual([
      { provider: 'google', subject: 'g-1', live: true },
      { provider: 'wallet', subject: '0xabc', live: false },
    ]);
    expect(await audited('identity_unlink')).toBe(1);
    await sync(a, 'did:privy:sync');
    expect(await audited('identity_link')).toBe(2);
    expect(await audited('identity_unlink')).toBe(1);
  });

  it('leaves a Telegram link alone', async () => {
    const a = await openSession(reader, redis, 'did:privy:sync-telegram');
    await owner.query(
      "INSERT INTO users.identities (principal_id, provider, subject) VALUES ($1, 'telegram', 'hmac')",
      [a.principal],
    );
    vendor.set('did:privy:sync-telegram', []);
    expect((await sync(a, 'did:privy:sync-telegram')).statusCode).toBe(200);
    expect(await rows(a.principal)).toEqual([{ provider: 'telegram', subject: 'hmac', live: true }]);
  });

  it('refuses a token of another user (403), a bad token (401) and a login another account holds (409)', async () => {
    const a = await openSession(reader, redis, 'did:privy:sync-a');
    const b = await openSession(reader, redis, 'did:privy:sync-b');
    expect((await sync(a, 'did:privy:sync-b')).statusCode).toBe(403);
    expect((await sync(a, 'bad')).statusCode).toBe(401);
    vendor.set('did:privy:sync-a', [{ provider: 'google', subject: 'shared' }]);
    vendor.set('did:privy:sync-b', [{ provider: 'google', subject: 'shared' }]);
    expect((await sync(a, 'did:privy:sync-a')).statusCode).toBe(200);
    expect((await sync(b, 'did:privy:sync-b')).statusCode).toBe(409);
    expect(await rows(b.principal)).toEqual([]);
  });

  it('fails closed with 503 and writes nothing when the vendor cannot be asked or is not configured', async () => {
    const a = await openSession(reader, redis, 'did:privy:sync-down');
    vendor.set('did:privy:sync-down', [{ provider: 'google', subject: 'g-down' }]);
    down = true;
    expect((await sync(a, 'did:privy:sync-down')).statusCode).toBe(503);
    down = false;
    expect((await sync(a, 'did:privy:sync-down', bare)).statusCode).toBe(503);
    expect(await rows(a.principal)).toEqual([]);
  });
});
