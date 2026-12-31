import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { portfolioSummarySchema } from '@invictus/schemas';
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

const get = (session: Opened) =>
  app.inject({
    method: 'GET',
    url: '/v1/me/portfolio/summary',
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });
const summary = async (session: Opened) => {
  const res = await get(session);
  expect(res.statusCode, res.body).toBe(200);
  return portfolioSummarySchema.parse(res.json());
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
      VALUES (1, 1, 'nft', 1, decode('2a', 'hex'), decode(repeat('aa', 20), 'hex'), 'closed', now(), 1);
    INSERT INTO market.positions (chain_no, variant_id, position_model, pool_id, position_ref, owner, status, closed_at, block_number)
      VALUES (1, 1, 'nft', 1, decode('2b', 'hex'), decode(repeat('aa', 20), 'hex'), 'closed', now(), 1);
    UPDATE market.positions SET status = 'open', closed_at = NULL, range_lower = -60, range_upper = 60,
      liquidity = 1000000000000000000;
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at) VALUES (1, 2, 'exact', now()), (2, 3, 'exact', now());`);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

/** A wallet and an open holding of the position, with the worker's valuation of it, for an account. */
const seed = async (
  session: Opened,
  address: string,
  valuation: { tick: number; inRange: boolean; value: string | null },
  position = 1,
) => {
  const wallet = (
    await owner.query<{ id: string }>(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
      [session.principal, address],
    )
  ).rows[0]?.id;
  await owner.query(
    'UPDATE market.positions SET owner = (SELECT address FROM wallet.wallets WHERE id = $1) WHERE position_id = $2',
    [wallet, position],
  );
  const holding = (
    await owner.query<{ id: string }>(
      `INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, capital_usd)
       VALUES ($1, $2, $3, 'open', clock_timestamp(), 1000) RETURNING id`,
      [session.principal, wallet, position],
    )
  ).rows[0]?.id;
  await owner.query(
    `INSERT INTO portfolio.valuations (holding_id, principal_id, amount0, amount1, pool_tick, in_range, value_usd,
        value_state, block_number, as_of)
     VALUES ($1, $2, 3000000000000000, 2000000000000000, $3, $4, $5::numeric, CASE WHEN $5::numeric IS NULL THEN 'unavailable' ELSE 'exact' END, 9, now())`,
    [holding, session.principal, valuation.tick, valuation.inRange, valuation.value],
  );
  return holding;
};

describe('getPortfolioSummary', () => {
  it('sums the open valuations into health and allocation, and states what is not stored', async () => {
    const a = await openSession(reader, redis, 'did:privy:summary');
    const b = await openSession(reader, redis, 'did:privy:summary-other');
    const empty = await summary(a);
    expect(empty).toMatchObject({
      activeLiquidityUsd: { status: 'unavailable' },
      activeRanges: 0,
      health: { inRange: { positions: 0, valueUsd: { status: 'exact', value: '0' } } },
      allocation: { chain: [], protocol: [], token: [] },
      realizedAllTimeUsd: { status: 'unavailable' },
      walletBalanceUsd: { status: 'unavailable' },
      unclaimedFeesUsd: { status: 'unavailable' },
    });
    await seed(a, 'a1'.repeat(20), { tick: 0, inRange: true, value: '750.5' });
    await seed(a, 'a2'.repeat(20), { tick: 55, inRange: true, value: '249.5' }, 2);
    const full = await summary(a);
    expect(full).toMatchObject({
      period: '7d',
      activeLiquidityUsd: { status: 'exact', value: '1000' },
      activeRanges: 2,
      wallets: 2,
      health: {
        inRange: { positions: 1, valueUsd: { value: '750.5' }, percent: '75.0500' },
        nearEdge: { positions: 1, valueUsd: { value: '249.5' }, percent: '24.9500' },
        outOfRange: { positions: 0, valueUsd: { value: '0' } },
      },
      allocation: {
        chain: [{ key: 'base', valueUsd: { value: '1000' }, percent: '100.0000' }],
        protocol: [{ key: 'uniswap', valueUsd: { value: '1000' } }],
        token: [],
      },
    });
    expect((await summary(b)).activeRanges).toBe(0);
  });

  it('leaves the total unavailable while a position is unvalued, never 0', async () => {
    const s = await openSession(reader, redis, 'did:privy:summary-unvalued');
    await seed(s, 'b1'.repeat(20), { tick: 0, inRange: true, value: '10' });
    await seed(s, 'b2'.repeat(20), { tick: 100, inRange: false, value: null }, 2);
    expect(await summary(s)).toMatchObject({
      activeLiquidityUsd: { status: 'unavailable' },
      health: {
        inRange: { valueUsd: { value: '10' } },
        outOfRange: { positions: 1, valueUsd: { status: 'unavailable' } },
      },
    });
  });

  it('reads the realized results of the period from the daily rollup', async () => {
    const s = await openSession(reader, redis, 'did:privy:summary-days');
    const today = new Date().toISOString().slice(0, 10);
    await owner.query(
      'INSERT INTO portfolio.totals (principal_id, chain_no, realized_usd, as_of) VALUES ($1, NULL, 30, now())',
      [s.principal],
    );
    await owner.query(
      `INSERT INTO portfolio.days (principal_id, chain_no, day, realized_usd) VALUES
         ($1, NULL, $2::date, 50), ($1, NULL, $2::date - 1, -20)`,
      [s.principal, today],
    );
    expect(await summary(s)).toMatchObject({
      realizedUsd: { status: 'exact', value: '30' },
      realizedAllTimeUsd: { status: 'exact', value: '30' },
      profitDays: 1,
      lossDays: 1,
      bestDay: { day: today, valueUsd: '50' },
    });
  });

  it('answers 404 for a chain that is not enabled', async () => {
    const s = await openSession(reader, redis, 'did:privy:summary-chain');
    const res = await app.inject({
      method: 'GET',
      url: '/v1/me/portfolio/summary?chain=bsc',
      headers: { cookie: `__Host-invictus_session=${s.cookie}` },
    });
    expect(res.statusCode).toBe(404);
  });
});
