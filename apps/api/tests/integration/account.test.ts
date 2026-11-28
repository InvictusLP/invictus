import { accountSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';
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
const me = (session: Opened) =>
  app.inject({ url: '/v1/me', headers: { cookie: `__Host-invictus_session=${session.cookie}` } });
const evm = (n: number) => `\\x${n.toString(16).padStart(40, '0')}`;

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

describe('getMe', () => {
  it('answers the account with its wallets, logins and the consents still required', async () => {
    const a = await openSession(reader, redis, 'did:privy:me-a');
    await owner.query(
      `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin, privy_wallet_id, label) VALUES
         ($1, 'evm', $2, 'embedded', 'created', 'pw-1', 'Main'),
         ($1, 'evm', $3, 'linked', 'linked', NULL, NULL),
         ($1, 'evm', $4, 'watch', NULL, NULL, 'Someone else')`,
      [a.principal, evm(0xaa), evm(0xbb), evm(0xcc)],
    );
    await owner.query("INSERT INTO users.identities (principal_id, provider, subject) VALUES ($1, 'google', 'g-1')", [
      a.principal,
    ]);
    await owner.query("INSERT INTO users.consents (principal_id, kind, text_version) VALUES ($1, 'terms', '1')", [
      a.principal,
    ]);
    const res = await me(a);
    expect(res.statusCode).toBe(200);
    const account = accountSchema.parse(res.json());
    expect(account.wallets.map((w) => [w.name, w.kind, w.privyWalletId])).toEqual([
      ['Main', 'embedded', 'pw-1'],
      ['0x0000…00bb', 'linked', null],
    ]);
    expect(account.wallets[0]?.id).toBe(`evm:0x${'0'.repeat(38)}aa`);
    expect(account.identities.map((i) => i.method)).toEqual(['google']);
    expect(account.consents.map((c) => [c.kind, c.version])).toEqual([['terms', '1']]);
    expect(account.requiredConsents.map((c) => [c.kind, c.version])).toEqual([
      ['terms', '2'],
      ['risk', '1'],
    ]);
  });

  it('shows one account nothing of another’s wallets, logins or consents', async () => {
    const a = await openSession(reader, redis, 'did:privy:me-iso-a');
    const b = await openSession(reader, redis, 'did:privy:me-iso-b');
    await owner.query(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', $2, 'linked', 'linked')",
      [b.principal, evm(0xdd)],
    );
    await owner.query("INSERT INTO users.consents (principal_id, kind, text_version) VALUES ($1, 'risk', '1')", [
      b.principal,
    ]);
    const account = accountSchema.parse((await me(a)).json());
    expect(account.wallets).toEqual([]);
    expect(account.consents).toEqual([]);
    expect(account.id).not.toBe(accountSchema.parse((await me(b)).json()).id);
  });

  it('asks a required text from the rows, not from the first twenty an account holds', async () => {
    const a = await openSession(reader, redis, 'did:privy:many-consents');
    await owner.query(
      `INSERT INTO users.consents (principal_id, kind, text_version)
       SELECT $1, 'risk', 'old-' || n FROM generate_series(1, 25) n`,
      [a.principal],
    );
    await owner.query("INSERT INTO users.consents (principal_id, kind, text_version) VALUES ($1, 'terms', '2')", [
      a.principal,
    ]);
    const account = accountSchema.parse((await me(a)).json());
    expect(account.requiredConsents.map((c) => [c.kind, c.version])).toEqual([['risk', '1']]);
    expect(account.consents.length).toBeLessThanOrEqual(20);
  });

  it('says its second factor is not known yet', async () => {
    const a = await openSession(reader, redis, 'did:privy:mfa');
    expect(accountSchema.parse((await me(a)).json()).mfa).toBeNull();
  });

  it('is never kept by a shared cache', async () => {
    const a = await openSession(reader, redis, 'did:privy:nostore');
    expect((await me(a)).headers['cache-control']).toBe('private, no-store');
  });

  it('is 401 without a session', async () => {
    expect((await app.inject('/v1/me')).statusCode).toBe(401);
  });
});
