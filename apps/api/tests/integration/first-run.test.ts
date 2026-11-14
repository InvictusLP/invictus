import { accountSchema, accountWalletSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { VendorWallet } from '../../src/auth/wallet-directory.ts';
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

/** What the vendor says each Privy user holds. */
const vendor = new Map<string, VendorWallet[]>();
const directory = { listUserWallets: async (user: string) => vendor.get(user) ?? [] };

const evm = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
let keys = 0;
const create = (session: Opened, body: object, server = app) =>
  server.inject({
    method: 'POST',
    url: '/v1/me/wallets',
    payload: body,
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      'idempotency-key': `wallet-create-${++keys}`,
    },
  });
const signedUp = async (user: string, wallets: VendorWallet[]) => {
  vendor.set(user, wallets);
  return openSession(reader, redis, user);
};
const held = (id: string, n: number): VendorWallet => ({ id, family: 'evm', address: evm(n), origin: 'created' });
const outbox = async (wallet: string) =>
  (await owner.query('SELECT payload FROM system.outbox WHERE key = $1', [wallet])).rows.map((row) => row.payload);
const proof = async (session: Opened, action = 'import-wallet', verified = true) =>
  (
    await owner.query<{ public_id: string }>(
      `INSERT INTO users.step_ups (principal_id, action, digest, challenge, expires_at, verified_at)
       VALUES ($1, $2, $3, 'c', now() + interval '1 minute', ${verified ? 'now()' : 'NULL'}) RETURNING public_id`,
      [session.principal, action, Buffer.alloc(32, 1)],
    )
  ).rows[0]?.public_id;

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
  app = await buildServer(
    options({
      walletDirectory: directory,
      settings: () => ({
        ...defaultSettings,
        'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
        'api.account': {
          open: true,
          consents: [
            { kind: 'terms', version: '2', url: '/legal/terms' },
            { kind: 'risk', version: '1', url: '/legal/risk' },
          ],
        },
      }),
    }),
  );
  bare = await buildServer(options({}));
});

afterAll(async () => {
  await Promise.all([app.close(), bare.close()]);
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const send = (session: Opened, method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({
    method,
    url,
    ...(payload && { payload }),
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      ...(method === 'POST' && { 'idempotency-key': `first-run-${++keys}` }),
    },
  });

describe('a new user', () => {
  it('accepts the required texts, makes a wallet and sees the address to fund, with the versions stored', async () => {
    const a = await signedUp('did:privy:first-run', [held('pw-first', 0x601)]);

    const before = accountSchema.parse((await send(a, 'GET', '/v1/me')).json());
    expect(before.consents).toEqual([]);
    const required = before.requiredConsents.map((c) => ({ kind: c.kind, version: c.version }));
    expect(required.length).toBeGreaterThan(0);

    let account = before;
    for (const consent of required) {
      const res = await send(a, 'POST', '/v1/me/consents', consent);
      expect(res.statusCode).toBe(200);
      account = accountSchema.parse(res.json());
    }
    expect(account.requiredConsents).toEqual([]);
    const stored = await owner.query<{ kind: string; text_version: string }>(
      'SELECT kind, text_version FROM users.consents WHERE principal_id = $1 ORDER BY kind',
      [a.principal],
    );
    expect(stored.rows.map((row) => ({ kind: row.kind, version: row.text_version }))).toEqual(
      [...required].sort((x, y) => x.kind.localeCompare(y.kind)),
    );

    const made = await send(a, 'POST', '/v1/me/wallets', {
      family: 'evm',
      name: 'Main',
      privyWalletId: 'pw-first',
      origin: 'created',
    });
    expect(made.statusCode).toBe(201);
    const wallet = accountWalletSchema.parse(made.json());
    expect(wallet.id).toBe(`evm:${evm(0x601)}`);

    const listed = (await send(a, 'GET', '/v1/me/wallets')).json();
    expect(JSON.stringify(listed)).toContain(evm(0x601));
  });

  it("shows nothing of another new user's consents or wallets", async () => {
    const a = await signedUp('did:privy:first-run-a', [held('pw-a', 0x611)]);
    const b = await signedUp('did:privy:first-run-b', []);
    const [required] = accountSchema.parse((await send(a, 'GET', '/v1/me')).json()).requiredConsents;
    await send(a, 'POST', '/v1/me/consents', { kind: required?.kind, version: required?.version });
    await send(a, 'POST', '/v1/me/wallets', { family: 'evm', name: 'A', privyWalletId: 'pw-a', origin: 'created' });
    const other = accountSchema.parse((await send(b, 'GET', '/v1/me')).json());
    expect(other.consents).toEqual([]);
    expect(JSON.stringify((await send(b, 'GET', '/v1/me/wallets')).json())).not.toContain(evm(0x611));
  });
});
