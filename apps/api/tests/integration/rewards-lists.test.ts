import { claimPageSchema, referredPageSchema } from '@invictus/contracts';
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

const get = (session: Opened, path: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/v1/me/rewards/${path}${query}`,
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });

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
    kind: 'public' as const,
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name)
      VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 6, 'USDC', 'USD Coin');`);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('listClaims', () => {
  it('lists the account’s claims newest first as stored, in pages, and no one else’s', async () => {
    const a = await openSession(reader, redis, 'did:privy:claims');
    const b = await openSession(reader, redis, 'did:privy:claims-other');
    const wallet = (
      await owner.query<{ id: string }>(
        "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
        [a.principal, 'ab'.repeat(20)],
      )
    ).rows[0]?.id;
    for (let n = 1; n <= 52; n++)
      await owner.query(
        `INSERT INTO reward.claims (principal_id, kind, chain_no, value_usd, token_id, amount, recipient_wallet_id, status, tx_hash,
            paid_at, requested_at)
         VALUES ($1, 'cashback', 1, $2::numeric, 1, $3, $4, $5, $6, $7, timestamptz '2026-01-01' + $2::int * interval '1 minute')`,
        [
          a.principal,
          n,
          n * 1_000_000,
          wallet,
          n === 52 ? 'paid' : n === 51 ? 'unknown' : 'queued',
          n === 52 ? Buffer.alloc(32, 0xcd) : null,
          n === 52 ? new Date('2026-02-01') : null,
        ],
      );
    const first = claimPageSchema.parse((await get(a, 'claims')).json());
    expect(first.rows).toHaveLength(50);
    expect(first.nextCursor).toBe('50');
    expect(first.rows[0]).toMatchObject({
      amountUsd: '52',
      chain: 'base',
      wallet: `0x${'ab'.repeat(20)}`,
      state: 'paid',
      txHash: `0x${'cd'.repeat(32)}`,
    });
    expect(first.rows[1]).toMatchObject({ amountUsd: '51', state: 'unknown', txHash: null });
    const second = claimPageSchema.parse((await get(a, 'claims', '?cursor=50')).json());
    expect(second.rows.map((row) => row.amountUsd)).toEqual(['2', '1']);
    expect(second.nextCursor).toBeNull();
    expect(claimPageSchema.parse((await get(b, 'claims')).json()).rows).toEqual([]);
    expect((await get(a, 'claims', '?cursor=zzz')).statusCode).toBe(400);
  });
});

describe('listReferred', () => {
  it('lists the users the account referred, masked, newest first, and only from the referrer’s side', async () => {
    const a = await openSession(reader, redis, 'did:privy:referrer');
    const b = await openSession(reader, redis, 'did:privy:referred-1');
    const c = await openSession(reader, redis, 'did:privy:referred-2');
    await owner.query(
      `INSERT INTO reward.referrals (referred_id, referrer_id, kind, attached_at, points, earned_usd) VALUES
         ($2, $1, 'direct', '2026-01-02', 12, 3.5), ($3, $1, 'indirect', '2026-01-03', 4, 0)`,
      [a.principal, b.principal, c.principal],
    );
    const page = referredPageSchema.parse((await get(a, 'referred')).json());
    expect(page.rows.map((row) => [row.kind, row.points, row.earnedUsd, row.handle])).toEqual([
      ['indirect', '4', '0', null],
      ['direct', '12', '3.5', null],
    ]);
    expect(page.rows[0]?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(page.rows[0]?.id).not.toBe(page.rows[1]?.id);
    expect(page.rows.every((row) => !JSON.stringify(row).includes(b.principal))).toBe(true);
    // A referred user sees no row of their own referrer here.
    expect(referredPageSchema.parse((await get(b, 'referred')).json()).rows).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });
});
