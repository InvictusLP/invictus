import { accountWalletSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { VendorWallet } from '../../src/auth/wallet-directory.ts';
import { importDigest } from '../../src/procedures/account/step-up.ts';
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
const proof = async (session: Opened, wallet: string, action = 'import-wallet', verified = true) =>
  (
    await owner.query<{ public_id: string }>(
      `INSERT INTO users.step_ups (principal_id, action, digest, challenge, expires_at, verified_at)
       VALUES ($1, $2, $3, 'c', now() + interval '1 minute', ${verified ? 'now()' : 'NULL'}) RETURNING public_id`,
      [session.principal, action, importDigest(wallet)],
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
  app = await buildServer(options({ walletDirectory: directory }));
  bare = await buildServer(options({}));
});

afterAll(async () => {
  await Promise.all([app.close(), bare.close()]);
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('createWallet', () => {
  it('registers a wallet Privy holds for the user, and a retry adds no second wallet or outbox row', async () => {
    const a = await signedUp('did:privy:create', [held('pw-1', 0x501)]);
    const body = { family: 'evm', name: 'Main', privyWalletId: 'pw-1', origin: 'created' };
    const res = await create(a, body);
    expect(res.statusCode).toBe(201);
    expect(accountWalletSchema.parse(res.json())).toMatchObject({
      id: `evm:${evm(0x501)}`,
      name: 'Main',
      kind: 'embedded',
      privyWalletId: 'pw-1',
    });
    const retry = await create(a, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(res.json());
    expect(await outbox(`evm:${evm(0x501)}`)).toEqual([{ type: 'wallet.added', v: 1, wallet: `evm:${evm(0x501)}` }]);
    const { rows } = await owner.query('SELECT origin FROM wallet.wallets WHERE privy_wallet_id = $1', ['pw-1']);
    expect(rows).toEqual([{ origin: 'created' }]);
  });

  it.each(['imported', undefined] as const)(
    'requires proof despite a created claim when vendor origin is %s',
    async (origin) => {
      const id = `pw-provenance-${origin ?? 'unknown'}`;
      const a = await signedUp(`did:privy:${id}`, [
        { id, family: 'evm', address: evm(origin ? 0x561 : 0x562), ...(origin && { origin }) },
      ]);
      const body = { family: 'evm', name: 'Claimed created', privyWalletId: id, origin: 'created' };
      const refused = await create(a, body);
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe('step_up_required');
      expect((await owner.query('SELECT 1 FROM wallet.wallets WHERE privy_wallet_id = $1', [id])).rowCount).toBe(0);
      expect(await outbox(`evm:${evm(origin ? 0x561 : 0x562)}`)).toEqual([]);
      expect((await create(a, { ...body, stepUpId: await proof(a, id) })).statusCode).toBe(201);
      expect(
        (await owner.query('SELECT kind, origin FROM wallet.wallets WHERE privy_wallet_id = $1', [id])).rows,
      ).toEqual([{ kind: 'imported', origin: 'imported' }]);
      await owner.query('UPDATE wallet.wallets SET removed_at = now() WHERE privy_wallet_id = $1', [id]);
      vendor.set(`did:privy:${id}`, [held(id, origin ? 0x561 : 0x562)]);
      expect((await create(a, body)).statusCode).toBe(403);
      expect((await create(a, { ...body, stepUpId: await proof(a, id) })).statusCode).toBe(201);
      expect(
        (await owner.query('SELECT kind, origin FROM wallet.wallets WHERE privy_wallet_id = $1', [id])).rows,
      ).toEqual([{ kind: 'imported', origin: 'imported' }]);
    },
  );

  it('is 403 for a wallet Privy does not hold for the user, in that family, and writes nothing', async () => {
    const a = await signedUp('did:privy:create-bad', [held('pw-own', 0x511)]);
    await signedUp('did:privy:create-other', [held('pw-other', 0x512)]);
    for (const [privyWalletId, family] of [
      ['pw-other', 'evm'],
      ['pw-own', 'solana'],
      ['pw-none', 'evm'],
    ]) {
      const res = await create(a, { family, name: 'X', privyWalletId, origin: 'created' });
      expect(res.statusCode, privyWalletId).toBe(403);
      expect(res.json().code).toBe('wallet_not_owned');
    }
    expect((await owner.query('SELECT 1 FROM wallet.wallets WHERE principal_id = $1', [a.principal])).rowCount).toBe(0);
    expect(await outbox(`evm:${evm(0x512)}`)).toEqual([]);
  });

  it('is 503 while there is no way to ask Privy', async () => {
    const a = await signedUp('did:privy:create-bare', [held('pw-b', 0x521)]);
    const res = await create(a, { family: 'evm', name: 'X', privyWalletId: 'pw-b', origin: 'created' }, bare);
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('wallets_unavailable');
  });

  it('needs a step-up for an import and spends it once, only when the wallet is made', async () => {
    const a = await signedUp('did:privy:import', [
      { ...held('pw-i1', 0x531), origin: 'imported' },
      { ...held('pw-i2', 0x532), origin: 'imported' },
    ]);
    const body = (privyWalletId: string, stepUpId?: string) => ({
      family: 'evm',
      name: 'Imported',
      privyWalletId,
      origin: 'imported',
      ...(stepUpId && { stepUpId }),
    });
    expect((await create(a, body('pw-i1'))).statusCode).toBe(400);
    for (const stepUpId of [
      'nosuchstepup1',
      await proof(a, 'pw-i1', 'send'),
      await proof(a, 'pw-i1', 'import-wallet', false),
      await proof(a, 'pw-i2'), // started for another wallet
    ]) {
      const res = await create(a, body('pw-i1', stepUpId));
      expect(res.statusCode, String(stepUpId)).toBe(403);
      expect(res.json().code).toBe('step_up_required');
    }
    const spent = await proof(a, 'pw-i1');
    const res = await create(a, body('pw-i1', spent));
    expect(res.statusCode).toBe(201);
    expect(res.json().kind).toBe('embedded');
    expect(
      (await owner.query("SELECT kind, origin FROM wallet.wallets WHERE privy_wallet_id = 'pw-i1'")).rows[0],
    ).toEqual({
      kind: 'imported',
      origin: 'imported',
    });
    expect((await create(a, body('pw-i2', spent))).statusCode).toBe(403);
    const retried = await create(a, body('pw-i1', spent));
    expect(retried.statusCode).toBe(201);
    expect(await outbox(`evm:${evm(0x531)}`)).toHaveLength(1);
  });

  it('is 409 for a sixth wallet in a family and for an address another account holds, and keeps the proof', async () => {
    const wallets = [1, 2, 3, 4, 5, 6].map((n) => held(`pw-l${n}`, 0x540 + n));
    const a = await signedUp('did:privy:limit', wallets);
    for (const { id } of wallets.slice(0, 5)) {
      const res = await create(a, { family: 'evm', name: id, privyWalletId: id, origin: 'created' });
      expect(res.statusCode, id).toBe(201);
    }
    const sixth = await create(a, { family: 'evm', name: 'six', privyWalletId: 'pw-l6', origin: 'created' });
    expect(sixth.statusCode).toBe(409);
    expect(sixth.json().code).toBe('wallet_limit');
    vendor.set(
      'did:privy:limit',
      wallets.map((wallet) => ({ ...wallet, origin: 'imported' })),
    );
    const unspent = await proof(a, 'pw-l6');
    const imported = await create(a, {
      family: 'evm',
      name: 'six',
      privyWalletId: 'pw-l6',
      origin: 'imported',
      stepUpId: unspent,
    });
    expect(imported.statusCode).toBe(409);
    expect(
      (await owner.query('SELECT used_at FROM users.step_ups WHERE public_id = $1', [unspent])).rows[0].used_at,
    ).toBeNull();

    const b = await signedUp('did:privy:taken', [held('pw-t', 0x541)]);
    const taken = await create(b, { family: 'evm', name: 'Mine', privyWalletId: 'pw-t', origin: 'created' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('wallet_taken');
  });

  it('brings a removed wallet back under the same key, and announces it again', async () => {
    const a = await signedUp('did:privy:revive', [held('pw-r', 0x551)]);
    const body = { family: 'evm', name: 'First', privyWalletId: 'pw-r', origin: 'created' };
    await create(a, body);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/v1/me/wallets/evm:${evm(0x551)}`,
          headers: { cookie: `__Host-invictus_session=${a.cookie}`, origin: webOrigin },
        })
      ).statusCode,
    ).toBe(204);
    const res = await create(a, { ...body, name: 'Again' });
    expect(res.statusCode).toBe(201);
    expect(res.json().name).toBe('Again');
    expect(
      (await owner.query('SELECT removed_at FROM wallet.wallets WHERE privy_wallet_id = $1', ['pw-r'])).rows[0]
        .removed_at,
    ).toBeNull();
    expect(await outbox(`evm:${evm(0x551)}`)).toHaveLength(2);
  });
});
