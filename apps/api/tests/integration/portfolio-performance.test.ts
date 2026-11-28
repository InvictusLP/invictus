import { portfolioHistoryPageSchema, portfolioPerformanceSchema } from '@invictus/contracts';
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

const get = async (session: Opened, path: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/v1/me/portfolio/${path}${query}`,
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });
const read = async <T>(session: Opened, path: string, schema: { parse: (v: unknown) => T }, query = '') => {
  const res = await get(session, path, query);
  expect(res.statusCode, res.body).toBe(200);
  return schema.parse(res.json());
};

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api -c timezone=America/Los_Angeles' });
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
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true),
             (2, 'eip155:1', 'ethereum', 'evm', 'Ethereum', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'Token B', 'trusted');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'anchor_tier', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, gaps, as_of, tvl_usd)
      VALUES (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', '{}', now(), 100);
    INSERT INTO market.positions (chain_no, variant_id, position_model, pool_id, position_ref, owner, status, closed_at, block_number)
      VALUES (1, 1, 'nft', 1, decode('2a', 'hex'), decode(repeat('aa', 20), 'hex'), 'closed', now(), 1);`);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

/** A wallet, a position closed three days ago after two days open, and the rollup of that day, for an account. */
const seed = async (session: Opened, address: string, net: string | null = '125') => {
  const wallet = (
    await owner.query<{ id: string }>(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
      [session.principal, address],
    )
  ).rows[0]?.id;
  await owner.query(
    `INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, closed_at, capital_usd, exit_usd,
        fees_usd, realized_usd, gas_usd, net_usd, partial)
     VALUES ($1, $2, 1, 'closed', now() - interval '5 days', now() - interval '3 days', 1000, 1100, 30, 130, 5, $3, false)`,
    [session.principal, wallet, net],
  );
  await owner.query(
    `INSERT INTO portfolio.days (principal_id, chain_no, day, realized_usd, profit_usd, loss_usd, fees_usd, volume_usd, closed, partial)
     VALUES ($1, NULL, (now() - interval '3 days')::date, 130, 130, 0, 30, 2000, 1, false)`,
    [session.principal],
  );
  await owner.query(
    'INSERT INTO portfolio.totals (principal_id, chain_no, net_usd, as_of) VALUES ($1, NULL, 105, now())',
    [session.principal],
  );
};

describe('getPortfolioPerformance', () => {
  it('totals the period from the stored closed positions and rollup, for the caller only', async () => {
    const a = await openSession(reader, redis, 'did:privy:perf-a');
    const b = await openSession(reader, redis, 'did:privy:perf-b');
    await seed(a, 'a1'.repeat(20));
    const own = await read(a, 'performance', portfolioPerformanceSchema);
    expect(own).toMatchObject({ period: '30d', closedPositions: 1, openedPositions: 1 });
    expect(own.netPnlUsd).toMatchObject({ status: 'exact', value: '125' });
    expect(own.feesEarnedUsd).toMatchObject({ status: 'exact', value: '30' });
    expect(own.totalVolumeUsd).toMatchObject({ status: 'exact', value: '2000' });
    expect(own.roiPercent).toMatchObject({ status: 'exact', value: '12.5000' });
    expect(own.winRate).toMatchObject({ status: 'exact', value: { wins: 1, closed: 1 } });
    expect(own.bestDay?.valueUsd).toBe('130');
    const other = await read(b, 'performance', portfolioPerformanceSchema);
    expect(other.closedPositions).toBe(0);
    expect(other.netPnlUsd.status).toBe('unavailable');
    expect(other.winRate.status).toBe('unavailable');
  });

  it('leaves a figure unavailable, never a partial sum, when a closed position is not valued', async () => {
    const a = await openSession(reader, redis, 'did:privy:perf-unvalued');
    await seed(a, 'b2'.repeat(20), null);
    const page = await read(a, 'performance', portfolioPerformanceSchema);
    expect(page.netPnlUsd.status).toBe('unavailable');
    expect(page.feesEarnedUsd.status).toBe('exact');
  });

  it('refuses a period it does not name, and a session-less caller', async () => {
    const a = await openSession(reader, redis, 'did:privy:perf-bad');
    expect((await get(a, 'performance', '?period=90d')).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/v1/me/portfolio/performance' })).statusCode).toBe(401);
  });
});

describe('listPortfolioHistory', () => {
  it("lists the caller's closed results by position and answers nothing of another account's", async () => {
    const a = await openSession(reader, redis, 'did:privy:hist-a');
    const b = await openSession(reader, redis, 'did:privy:hist-b');
    await seed(a, 'c3'.repeat(20));
    const own = await read(a, 'history', portfolioHistoryPageSchema, '?cursor=0');
    expect(own.rows).toHaveLength(1);
    expect(own.nextCursor).toBeNull();
    expect((await read(b, 'history', portfolioHistoryPageSchema, '?cursor=0')).rows).toEqual([]);
    expect((await get(a, 'history', '?cursor=x')).statusCode).toBe(400);
    expect((await get(a, 'history', '?cursor=0&chain=nowhere')).statusCode).toBe(400);
  });
});
