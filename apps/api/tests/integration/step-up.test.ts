import { webcrypto } from 'node:crypto';
import { stepUpChallengeSchema, stepUpGrantSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { base58 } from '@invictus/protocols';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { importDigest, requireStepUp } from '../../src/procedures/account/step-up.ts';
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

const wallet = () => privateKeyToAccount(generatePrivateKey());
const bytes = (account: { address: string }) => Buffer.from(account.address.slice(2), 'hex');
let keys = 0;
const post = (url: string, session: Opened, payload: object) =>
  app.inject({
    method: 'POST',
    url,
    payload,
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      'idempotency-key': `step-up-${++keys}`,
    },
  });
const start = async (session: Opened, body: object = { action: 'export-key' }) =>
  stepUpChallengeSchema.parse((await post('/v1/me/step-up', session, body)).json());
const embedded = (session: Opened, address: Buffer, vm: 'evm' | 'svm', kind = 'embedded') =>
  owner.query(`INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, $2, $3, $4, $5)`, [
    session.principal,
    vm,
    address,
    kind,
    kind === 'linked' ? 'linked' : 'created',
  ]);
const row = async (id: string) =>
  (await owner.query('SELECT verified_at, wallet_id, challenge FROM users.step_ups WHERE public_id = $1', [id]))
    .rows[0];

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

describe('startStepUp', () => {
  it('binds an import to its Privy wallet: the challenge names it, the digest is its own, and no other action may name one', async () => {
    const a = await openSession(reader, redis, 'did:privy:start-import');
    const challenge = await start(a, { action: 'import-wallet', privyWalletId: 'pw-import-1' });
    expect(challenge.challenge).toMatch(
      /^INVICTUS step-up\naction: import-wallet\nwallet: pw-import-1\nnonce: [0-9a-f]{32}$/,
    );
    const stored = await owner.query<{ digest: Buffer }>('SELECT digest FROM users.step_ups WHERE public_id = $1', [
      challenge.challengeId,
    ]);
    expect(stored.rows[0]?.digest).toEqual(importDigest('pw-import-1'));
    expect(importDigest('pw-import-1')).not.toEqual(importDigest('pw-import-2'));
    for (const body of [
      { action: 'import-wallet' },
      { action: 'import-wallet', privyWalletId: 'has space' },
      { action: 'export-key', privyWalletId: 'pw-import-1' },
    ])
      expect((await post('/v1/me/step-up', a, body)).statusCode, JSON.stringify(body)).toBe(400);
  });

  it('makes a challenge of 60 seconds that names the action, with a nonce of its own each time', async () => {
    const a = await openSession(reader, redis, 'did:privy:start');
    const first = await start(a);
    const second = await start(a);
    expect(first.challenge).toMatch(/^INVICTUS step-up\naction: export-key\nnonce: [0-9a-f]{32}$/);
    expect(first.challenge).not.toBe(second.challenge);
    expect(Math.abs(first.expiresAt - (Date.now() / 1000 + 60))).toBeLessThan(5);
    expect((await row(first.challengeId)).challenge).toBe(first.challenge);
  });

  it('binds a send to its operation and the review the server built, and refuses one it cannot bind', async () => {
    const a = await openSession(reader, redis, 'did:privy:start-send');
    const b = await openSession(reader, redis, 'did:privy:start-send-b');
    const address = Buffer.alloc(20, 9);
    await embedded(a, address, 'evm');
    await embedded(b, Buffer.alloc(20, 8), 'evm');
    const wallet = async (session: Opened, hash: Buffer | null) => {
      const found = await owner.query<{ id: string }>('SELECT id FROM wallet.wallets WHERE principal_id = $1', [
        session.principal,
      ]);
      return (
        await owner.query<{ public_id: string }>(
          `INSERT INTO execution.operations (principal_id, wallet_id, kind, status, summary, request, review, review_hash)
           VALUES ($1, $2, 'send', 'review', 'Send', '{}', '{}', $3) RETURNING public_id`,
          [session.principal, found.rows[0]?.id, hash],
        )
      ).rows[0]?.public_id;
    };
    const mine = await wallet(a, Buffer.alloc(32, 7));
    const unreviewed = await wallet(a, null);
    const theirs = await wallet(b, Buffer.alloc(32, 6));
    const challenge = await start(a, { action: 'send', operationId: mine });
    expect(challenge.challenge).toContain(`\noperation: ${mine}\n`);
    const digest = (
      await owner.query('SELECT digest FROM users.step_ups WHERE public_id = $1', [challenge.challengeId])
    ).rows[0].digest;
    expect(digest).toEqual(Buffer.alloc(32, 7));
    for (const operationId of [unreviewed, theirs, 'nosuchoperation1']) {
      const res = await post('/v1/me/step-up', a, { action: 'send', operationId });
      expect(res.statusCode, String(operationId)).toBe(403);
    }
    expect((await post('/v1/me/step-up', a, { action: 'send' })).statusCode).toBe(400);
  });
});

describe('requireStepUp', () => {
  it('spends a send’s proof only on its own operation and the review it was started for', async () => {
    const signer = wallet();
    const a = await openSession(reader, redis, 'did:privy:spend-send');
    await embedded(a, bytes(signer), 'evm');
    const walletId = (
      await owner.query<{ id: string }>('SELECT id FROM wallet.wallets WHERE principal_id = $1', [a.principal])
    ).rows[0]?.id;
    const operation = async (hash: Buffer) =>
      (
        await owner.query<{ id: string; public_id: string }>(
          `INSERT INTO execution.operations (principal_id, wallet_id, kind, status, summary, request, review, review_hash)
           VALUES ($1, $2, 'send', 'review', 'Send', '{}', '{}', $3) RETURNING id, public_id`,
          [a.principal, walletId, hash],
        )
      ).rows[0] as { id: string; public_id: string };
    const [first, other] = [await operation(Buffer.alloc(32, 1)), await operation(Buffer.alloc(32, 2))];
    const proof = async (target: { public_id: string }) => {
      const challenge = await start(a, { action: 'send', operationId: target.public_id });
      const signature = await signer.signMessage({ message: challenge.challenge });
      const res = await post(`/v1/me/step-up/${challenge.challengeId}`, a, { address: signer.address, signature });
      expect(res.statusCode).toBe(200);
      return challenge.challengeId;
    };
    const spend = async (id: string, review?: { operationId: string; reviewHash: Buffer }) => {
      const client = await reader.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.principal_id', $1, true)", [a.principal]);
        await requireStepUp(client as never, id, 'send', review);
        await client.query('COMMIT');
        return 'spent';
      } catch (error) {
        await client.query('ROLLBACK');
        return (error as { code?: string }).code ?? 'refused';
      } finally {
        client.release();
      }
    };
    const hash = (n: number) => Buffer.alloc(32, n);
    const id = await proof(first);
    expect(await spend(id, { operationId: other.id, reviewHash: hash(2) })).toBe('step_up_required'); // A for B
    expect(await spend(id, { operationId: first.id, reviewHash: hash(9) })).toBe('step_up_required'); // review changed
    expect(await spend(id)).toBe('step_up_required'); // a send without its operation
    expect(await spend(id, { operationId: first.id, reviewHash: hash(1) })).toBe('spent');
    expect(await spend(id, { operationId: first.id, reviewHash: hash(1) })).toBe('step_up_required'); // once
  });
});

describe('finishStepUp', () => {
  it('answers a proof for an EVM embedded wallet’s signature, and is 410 for a second answer', async () => {
    const signer = wallet();
    const a = await openSession(reader, redis, 'did:privy:finish');
    await embedded(a, bytes(signer), 'evm');
    const challenge = await start(a);
    const signature = await signer.signMessage({ message: challenge.challenge });
    const res = await post(`/v1/me/step-up/${challenge.challengeId}`, a, { address: signer.address, signature });
    expect(res.statusCode).toBe(200);
    const grant = stepUpGrantSchema.parse(res.json());
    expect(grant.stepUpId).toBe(challenge.challengeId);
    expect(Math.abs(grant.validUntil - (Date.now() / 1000 + 60))).toBeLessThan(5);
    expect((await row(challenge.challengeId)).verified_at).not.toBeNull();
    const again = await post(`/v1/me/step-up/${challenge.challengeId}`, a, { address: signer.address, signature });
    expect(again.statusCode).toBe(410);
  });

  it('answers a proof for a Solana embedded wallet’s signature', async () => {
    const a = await openSession(reader, redis, 'did:privy:finish-solana');
    const pair = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
    const mint = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey));
    await embedded(a, mint, 'svm');
    const challenge = await start(a);
    const signed = await webcrypto.subtle.sign('Ed25519', pair.privateKey, Buffer.from(challenge.challenge));
    const res = await post(`/v1/me/step-up/${challenge.challengeId}`, a, {
      address: base58(mint),
      signature: Buffer.from(signed).toString('base64'),
    });
    expect(res.statusCode).toBe(200);
  });

  it('is 403 for a signature that is not the wallet’s and keeps the challenge open for the right one', async () => {
    const signer = wallet();
    const a = await openSession(reader, redis, 'did:privy:finish-bad');
    await embedded(a, bytes(signer), 'evm');
    const challenge = await start(a);
    const wrong = await wallet().signMessage({ message: challenge.challenge });
    const refused = await post(`/v1/me/step-up/${challenge.challengeId}`, a, {
      address: signer.address,
      signature: wrong,
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('signature_invalid');
    expect((await row(challenge.challengeId)).verified_at).toBeNull();
    const signature = await signer.signMessage({ message: challenge.challenge });
    expect(
      (await post(`/v1/me/step-up/${challenge.challengeId}`, a, { address: signer.address, signature })).statusCode,
    ).toBe(200);
  });

  it('is 403 for a wallet the account does not hold with Privy: linked, another account’s or unknown', async () => {
    const a = await openSession(reader, redis, 'did:privy:finish-wallet');
    const b = await openSession(reader, redis, 'did:privy:finish-wallet-b');
    const [linked, theirs, signer] = [wallet(), wallet(), wallet()];
    await embedded(a, bytes(linked), 'evm', 'linked');
    await embedded(b, bytes(theirs), 'evm');
    const challenge = await start(a);
    for (const account of [linked, theirs, signer]) {
      const signature = await account.signMessage({ message: challenge.challenge });
      const res = await post(`/v1/me/step-up/${challenge.challengeId}`, a, { address: account.address, signature });
      expect(res.statusCode, account.address).toBe(403);
      expect(res.json().code).toBe('wallet_not_allowed');
    }
  });

  it('is 410 past its time and 404 for a challenge that is not the caller’s', async () => {
    const signer = wallet();
    const a = await openSession(reader, redis, 'did:privy:finish-gone');
    const b = await openSession(reader, redis, 'did:privy:finish-gone-b');
    await embedded(a, bytes(signer), 'evm');
    const challenge = await start(a);
    const signature = await signer.signMessage({ message: challenge.challenge });
    const body = { address: signer.address, signature };
    expect((await post(`/v1/me/step-up/${challenge.challengeId}`, b, body)).statusCode).toBe(404);
    expect((await post('/v1/me/step-up/nosuchchallenge1', a, body)).statusCode).toBe(404);
    await owner.query("UPDATE users.step_ups SET expires_at = now() - interval '1 second' WHERE public_id = $1", [
      challenge.challengeId,
    ]);
    expect((await post(`/v1/me/step-up/${challenge.challengeId}`, a, body)).statusCode).toBe(410);
    expect((await row(challenge.challengeId)).verified_at).toBeNull();
  });
});
