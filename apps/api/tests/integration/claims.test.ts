import { claimPageSchema } from '@invictus/contracts';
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

describe('claims', () => {
  let database: TestDatabase;
  let owner: pg.Pool;
  let reader: pg.Pool;
  let redis: Redis;
  let app: FastifyInstance;

  const get = (session: Opened, query = '') =>
    app.inject({
      method: 'GET',
      url: `/v1/me/rewards/claims${query}`,
      headers: { cookie: `__Host-invictus_session=${session.cookie}`, origin: webOrigin },
    });
  const claim = async (principal: string, wallet: string, n: number, status: string, hash: string | null) =>
    owner.query(
      `INSERT INTO reward.claims (principal_id, kind, chain_no, value_usd, token_id, amount, recipient_wallet_id, status, tx_hash, requested_at, paid_at)
       VALUES ($1, 'cashback', 1, '12.50', 1, 12500000, $2, $3, decode($4, 'hex'), timestamptz '2026-01-01' + $5 * interval '1 second',
               CASE WHEN $3 = 'paid' THEN now() END)`,
      [principal, wallet, status, hash, n],
    );
  const walletOf = async (principal: string, byte: string) =>
    (
      await owner.query<{ id: string }>(
        "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode(repeat($2, 20), 'hex'), 'embedded', 'created') RETURNING id",
        [principal, byte],
      )
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'));
    owner = database.pool({ max: 2 });
    reader = database.pool({ max: 4, options: '-c role=api' });
    redis = new Redis(inject('redisUrl'));
    app = await buildServer({
      ...serverBase,
      settings: () => defaultSettings,
      kind: 'public' as const,
      services: { pool: reader, redis, ping: async () => true } as unknown as Services,
      log: silentLog,
      lifecycle: { draining: false },
    });
    await owner.query(`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
        VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier)
        VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 6, 'USDC', 'USD Coin', 'trusted');`);
  });

  afterAll(async () => {
    await app.close();
    redis.disconnect();
    await Promise.all([owner.end(), reader.end()]);
    await database.drop();
  });

  it("lists only the caller's claims, newest first, as stored, in pages", async () => {
    const me = await openSession(reader, redis, 'did:privy:cl-me');
    const other = await openSession(reader, redis, 'did:privy:cl-other');
    const w = await walletOf(me.principal, '33');
    await claim(me.principal, w, 1, 'paid', 'ab'.repeat(32));
    await claim(me.principal, w, 2, 'queued', null);
    await claim(other.principal, await walletOf(other.principal, '44'), 3, 'pending', null);
    const page = claimPageSchema.parse((await get(me)).json());
    expect(page.rows.map((r) => [r.state, r.amountUsd, r.chain, r.txHash])).toEqual([
      ['queued', '12.50', 'base', null],
      ['paid', '12.50', 'base', `0x${'ab'.repeat(32)}`],
    ]);
    expect(page.rows[0]?.wallet).toBe(`evm:0x${'33'.repeat(20)}`);
    const first = claimPageSchema.parse((await get(me, '?cursor=1')).json());
    expect(first.rows.map((r) => r.state)).toEqual(['paid']);
    expect(claimPageSchema.parse((await get(other)).json()).rows).toHaveLength(1);
    expect(
      claimPageSchema.parse((await get(await openSession(reader, redis, 'did:privy:cl-none'))).json()).rows,
    ).toEqual([]);
    expect((await get(me, '?cursor=x')).statusCode).toBe(400);
  });
});
