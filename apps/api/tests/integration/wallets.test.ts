import { accountWalletSchema, approvalPageSchema, walletListSchema } from '@invictus/contracts';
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

const hex = (n: number) => `\\x${n.toString(16).padStart(40, '0')}`;
const ref = (n: number) => `evm:0x${n.toString(16).padStart(40, '0')}`;
let keys = 0;
const call = (method: 'GET' | 'PATCH' | 'DELETE', url: string, session: Opened, payload?: object) =>
  app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload }),
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      ...(method === 'GET' ? {} : { origin: webOrigin, 'idempotency-key': `wallets-${++keys}` }),
    },
  });
const wallet = async (session: Opened, n: number, kind = 'embedded', label: string | null = null) =>
  (
    await owner.query<{ id: string }>(
      `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin, label)
       VALUES ($1, 'evm', $2, $3, $4, $5) RETURNING id`,
      [session.principal, hex(n), kind, kind === 'watch' ? null : 'created', label],
    )
  ).rows[0]?.id ?? '';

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
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true),
             (2, 'eip155:1', 'ethereum', 'evm', 'Ethereum', 1, 64, 20000, true);
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier) VALUES
      (1, 'evm', 'erc20', decode(repeat('aa', 20), 'hex'), 6, 'USDC', 'USD Coin', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('bb', 20), 'hex'), 18, 'ZED', 'Zed', 'trusted'),
      (2, 'evm', 'erc20', decode(repeat('cc', 20), 'hex'), 18, 'OTH', 'Other', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('dd', 20), 'hex'), 18, 'OLD', 'Old price', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('ee', 20), 'hex'), 18, 'JUNK', 'Not in the registry', 'unknown');
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at) VALUES
      (1, 1, 'exact', now()), (3, 2, 'exact', now()), (4, 4, 'exact', now() - interval '30 days'), (5, 9, 'exact', now());
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('renameWallet', () => {
  it('renames the wallet and answers it', async () => {
    const a = await openSession(reader, redis, 'did:privy:rename');
    await wallet(a, 0x101, 'embedded', 'Old');
    const res = await call('PATCH', `/v1/me/wallets/${ref(0x101)}`, a, { name: 'Savings' });
    expect(res.statusCode).toBe(200);
    expect(accountWalletSchema.parse(res.json())).toMatchObject({ id: ref(0x101), name: 'Savings' });
  });

  it('answers 404 for another account’s wallet, a removed one, a watched one and a malformed reference', async () => {
    const a = await openSession(reader, redis, 'did:privy:rename-a');
    const b = await openSession(reader, redis, 'did:privy:rename-b');
    await wallet(b, 0x111);
    await wallet(a, 0x112);
    await wallet(a, 0x113, 'watch');
    await owner.query('UPDATE wallet.wallets SET removed_at = now() WHERE address = $1', [hex(0x112)]);
    for (const id of [ref(0x111), ref(0x112), ref(0x113), 'evm:0x12', 'solana:0OIl']) {
      expect((await call('PATCH', `/v1/me/wallets/${id}`, a, { name: 'X' })).statusCode, id).toBe(404);
    }
    const { rows } = await owner.query('SELECT label FROM wallet.wallets WHERE address = $1', [hex(0x111)]);
    expect(rows[0].label).toBeNull();
  });
});

describe('removeWallet', () => {
  it('stops showing the wallet and keeps its row', async () => {
    const a = await openSession(reader, redis, 'did:privy:remove');
    await wallet(a, 0x201);
    expect((await call('DELETE', `/v1/me/wallets/${ref(0x201)}`, a)).statusCode).toBe(204);
    const { rows } = await owner.query('SELECT removed_at FROM wallet.wallets WHERE address = $1', [hex(0x201)]);
    expect(rows[0].removed_at).not.toBeNull();
    expect((await call('DELETE', `/v1/me/wallets/${ref(0x201)}`, a)).statusCode).toBe(404);
  });

  it('answers 404 for another account’s wallet and leaves it', async () => {
    const a = await openSession(reader, redis, 'did:privy:remove-a');
    const b = await openSession(reader, redis, 'did:privy:remove-b');
    await wallet(b, 0x211);
    expect((await call('DELETE', `/v1/me/wallets/${ref(0x211)}`, a)).statusCode).toBe(404);
    const { rows } = await owner.query('SELECT removed_at FROM wallet.wallets WHERE address = $1', [hex(0x211)]);
    expect(rows[0].removed_at).toBeNull();
  });

  it('answers 409 wallet_busy with the operation and chain while an operation holds the wallet', async () => {
    const a = await openSession(reader, redis, 'did:privy:busy');
    const id = await wallet(a, 0x221);
    const op = await owner.query<{ id: string; public_id: string }>(
      `INSERT INTO execution.operations (principal_id, wallet_id, kind, chain_no, status, summary, request)
       VALUES ($1, $2, 'swap', 1, 'pending', 'Swap', '{}') RETURNING id, public_id`,
      [a.principal, id],
    );
    await owner.query(
      `INSERT INTO execution.nonces (wallet_id, chain_no, principal_id, next_nonce, locked_by_operation_id, locked_until)
       VALUES ($1, 1, $2, 0, $3, now() + interval '1 minute')`,
      [id, a.principal, op.rows[0]?.id],
    );
    const res = await call('DELETE', `/v1/me/wallets/${ref(0x221)}`, a);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      code: 'wallet_busy',
      operationId: op.rows[0]?.public_id,
      wallet: ref(0x221),
      chain: 'base',
    });
    await owner.query("UPDATE execution.nonces SET locked_until = now() - interval '1 second' WHERE wallet_id = $1", [
      id,
    ]);
    expect((await call('DELETE', `/v1/me/wallets/${ref(0x221)}`, a)).statusCode).toBe(204);
  });
});

describe('listApprovals', () => {
  const approve = (walletId: string, principal: string, token: number, spender: number, via: string, amount: string) =>
    owner.query(
      `INSERT INTO portfolio.approvals (wallet_id, token_id, spender, principal_id, via, amount, block_number, observed_at)
       VALUES ($1, $2, $3, $4, $5, $6, 1, now())`,
      [walletId, token, hex(spender), principal, via, amount],
    );

  it('lists nonzero approvals, the largest value at risk first, with the amount the wallet holds as the cap', async () => {
    const a = await openSession(reader, redis, 'did:privy:approvals');
    const id = await wallet(a, 0x301);
    await owner.query(
      `INSERT INTO portfolio.balances (wallet_id, token_id, principal_id, amount, block_number, observed_at)
       VALUES ($1, 1, $2, 5000000, 1, now()), ($1, 3, $2, 1000000000000000000, 1, now())`,
      [id, a.principal],
    );
    await approve(id, a.principal, 1, 0x1, 'direct', String(2n ** 256n - 1n)); // USDC, unlimited: holds 5
    await approve(id, a.principal, 3, 0x2, 'direct', '3000000000000000000'); // OTH on ethereum: holds 1 at 2
    await approve(id, a.principal, 2, 0x3, 'direct', '0'); // revoked
    await approve(id, a.principal, 1, 0x4, 'direct', '7');
    await owner.query(
      "UPDATE portfolio.approvals SET via = 'permit2', expires_at = now() - interval '1 day' WHERE spender = $1",
      [hex(0x4)],
    );
    const res = await call('GET', `/v1/me/wallets/${ref(0x301)}/approvals`, a);
    expect(res.statusCode).toBe(200);
    const page = approvalPageSchema.parse(res.json());
    expect(page.items.map((item) => [item.token.symbol, item.spender.address.slice(-1), item.unlimited])).toEqual([
      ['USDC', '1', true],
      ['OTH', '2', false],
    ]);
    expect(page.items.map((item) => item.valueAtRiskUsd)).toMatchObject([
      { status: 'exact', value: '5.000000' },
      { status: 'exact', value: '2.000000' },
    ]);
    expect(page.nextCursor).toBeNull();
    const base = await call('GET', `/v1/me/wallets/${ref(0x301)}/approvals?chain=base`, a);
    expect(approvalPageSchema.parse(base.json()).items.map((item) => item.token.symbol)).toEqual(['USDC']);
    const first = await call('GET', `/v1/me/wallets/${ref(0x301)}/approvals?limit=1`, a);
    const { nextCursor, items } = approvalPageSchema.parse(first.json());
    expect(items).toHaveLength(1);
    expect(nextCursor).toBe('1');
    const second = await call('GET', `/v1/me/wallets/${ref(0x301)}/approvals?limit=1&cursor=${nextCursor}`, a);
    expect(approvalPageSchema.parse(second.json()).items.map((item) => item.token.symbol)).toEqual(['OTH']);
  });

  it('distinguishes a missing balance from a measured zero and caps risk at the allowance', async () => {
    const a = await openSession(reader, redis, 'did:privy:approvals-nobalance');
    const id = await wallet(a, 0x312);
    await approve(id, a.principal, 1, 0x1, 'direct', '5000000');
    const read = async () =>
      approvalPageSchema.parse((await call('GET', `/v1/me/wallets/${ref(0x312)}/approvals`, a)).json());
    expect((await read()).items[0]?.valueAtRiskUsd).toEqual({
      status: 'unavailable',
      reason: 'no balance yet',
    });
    await owner.query(
      `INSERT INTO portfolio.balances (wallet_id, token_id, principal_id, amount, block_number, observed_at)
       VALUES ($1, 1, $2, 0, 1, now())`,
      [id, a.principal],
    );
    expect((await read()).items[0]?.valueAtRiskUsd).toMatchObject({ status: 'exact', value: '0.000000' });
    await owner.query('UPDATE portfolio.balances SET amount = 10000000 WHERE wallet_id = $1', [id]);
    expect((await read()).items[0]?.valueAtRiskUsd).toMatchObject({ status: 'exact', value: '5.000000' });
  });

  it('values what is at risk as unavailable, never zero, when the token has no price', async () => {
    const a = await openSession(reader, redis, 'did:privy:approvals-noprice');
    const id = await wallet(a, 0x311);
    await approve(id, a.principal, 2, 0x1, 'direct', '5');
    const page = approvalPageSchema.parse((await call('GET', `/v1/me/wallets/${ref(0x311)}/approvals`, a)).json());
    expect(page.items[0]?.valueAtRiskUsd.status).toBe('unavailable');
  });

  it('answers 404 for another account’s wallet, and a 400 for a cursor that is not one', async () => {
    const a = await openSession(reader, redis, 'did:privy:approvals-a');
    const b = await openSession(reader, redis, 'did:privy:approvals-b');
    const id = await wallet(b, 0x321);
    await approve(id, b.principal, 1, 0x1, 'direct', '5');
    expect((await call('GET', `/v1/me/wallets/${ref(0x321)}/approvals`, a)).statusCode).toBe(404);
    expect((await call('GET', `/v1/me/wallets/${ref(0x321)}/approvals?cursor=abc`, b)).statusCode).toBe(400);
  });
});

describe('listWallets', () => {
  const hold = (walletId: string, principal: string, token: number, amount: string) =>
    owner.query(
      `INSERT INTO portfolio.balances (wallet_id, token_id, principal_id, amount, block_number, observed_at)
       VALUES ($1, $2, $3, $4, 1, now())`,
      [walletId, token, principal, amount],
    );

  it('lists each wallet with what it holds, valued at the stored prices, the largest first', async () => {
    const a = await openSession(reader, redis, 'did:privy:list');
    const main = await wallet(a, 0x401, 'embedded', 'Main');
    await wallet(a, 0x402, 'linked');
    await wallet(a, 0x403, 'watch');
    await hold(main, a.principal, 1, '5000000'); // 5 USDC at 1
    await hold(main, a.principal, 3, '1000000000000000000'); // 1 OTH at 2
    await hold(main, a.principal, 5, '1'); // not in the registry
    const op = await owner.query<{ id: string }>(
      `INSERT INTO execution.operations (principal_id, wallet_id, kind, chain_no, status, summary, request)
       VALUES ($1, $2, 'swap', 1, 'pending', 'Swap', '{}') RETURNING id`,
      [a.principal, main],
    );
    await owner.query(
      `INSERT INTO execution.reservations (principal_id, operation_id, wallet_id, token_id, amount, released_at)
       VALUES ($1, $2, $3, 1, 1000000, NULL), ($1, $2, $3, 1, 2000000, now())`,
      [a.principal, op.rows[0]?.id, main],
    );
    const res = await call('GET', '/v1/me/wallets', a);
    expect(res.statusCode).toBe(200);
    const list = walletListSchema.parse(res.json());
    expect(list.totalUsd).toMatchObject({ status: 'exact', value: '7.000000' });
    expect(list.wallets.map((w) => [w.name, w.kind, w.valueUsd.status])).toEqual([
      ['Main', 'embedded', 'exact'],
      ['0x0000…0402', 'linked', 'exact'],
    ]);
    const [first, second] = list.wallets;
    expect(first?.percent).toBe('100.00');
    expect(
      first?.holdings.map((h) => [h.token.symbol, h.amount, h.reserved, h.available, h.inTransit, h.percent]),
    ).toEqual([
      ['USDC', '5000000', '1000000', '4000000', '0', '71.42'],
      ['OTH', '1000000000000000000', '0', '1000000000000000000', '0', '28.57'],
    ]);
    expect(second).toMatchObject({ valueUsd: { status: 'exact', value: '0.000000' }, percent: '0.00', holdings: [] });
  });

  it('leaves a wallet, and the total, unvalued rather than partly added when a holding has no price', async () => {
    const a = await openSession(reader, redis, 'did:privy:list-noprice');
    const id = await wallet(a, 0x411);
    await hold(id, a.principal, 1, '5000000');
    await hold(id, a.principal, 2, '1000000000000000000'); // ZED has no price
    const list = walletListSchema.parse((await call('GET', '/v1/me/wallets', a)).json());
    expect(list.totalUsd.status).toBe('unavailable');
    expect(list.wallets[0]).toMatchObject({ valueUsd: { status: 'unavailable' }, percent: null });
    expect(list.wallets[0]?.holdings.map((h) => [h.token.symbol, h.valueUsd.status, h.percent])).toEqual([
      ['USDC', 'exact', null],
      ['ZED', 'unavailable', null],
    ]);
  });

  it('calls a value stale when its price is older than the bound', async () => {
    const a = await openSession(reader, redis, 'did:privy:list-stale');
    const id = await wallet(a, 0x421);
    await hold(id, a.principal, 1, '5000000');
    await hold(id, a.principal, 4, '1000000000000000000');
    const list = walletListSchema.parse((await call('GET', '/v1/me/wallets', a)).json());
    expect(list.wallets[0]?.holdings.map((h) => [h.token.symbol, h.valueUsd.status])).toEqual([
      ['USDC', 'exact'],
      ['OLD', 'stale'],
    ]);
    expect(list.totalUsd).toMatchObject({ status: 'stale', value: '9.000000' });
  });

  it('shows one account nothing of another’s wallets or balances, and is 401 without a session', async () => {
    const a = await openSession(reader, redis, 'did:privy:list-a');
    const b = await openSession(reader, redis, 'did:privy:list-b');
    const id = await wallet(b, 0x431);
    await hold(id, b.principal, 1, '5000000');
    const list = walletListSchema.parse((await call('GET', '/v1/me/wallets', a)).json());
    expect(list.wallets).toEqual([]);
    expect(list.totalUsd).toMatchObject({ status: 'exact', value: '0.000000' });
    expect((await app.inject('/v1/me/wallets')).statusCode).toBe(401);
  });
});
