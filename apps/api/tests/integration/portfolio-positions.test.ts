import { positionListSchema } from '@invictus/contracts';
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

const get = (session: Opened) =>
  app.inject({
    method: 'GET',
    url: '/v1/me/positions',
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });
const positions = async (session: Opened) => {
  const res = await get(session);
  expect(res.statusCode, res.body).toBe(200);
  return positionListSchema.parse(res.json());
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
    UPDATE market.positions SET status = 'open', closed_at = NULL, range_lower = -60, range_upper = 60,
      liquidity = 1000000000000000000 WHERE position_id = 1;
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
) => {
  const wallet = (
    await owner.query<{ id: string }>(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
      [session.principal, address],
    )
  ).rows[0]?.id;
  const holding = (
    await owner.query<{ id: string }>(
      `INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, capital_usd)
       VALUES ($1, $2, 1, 'open', '2026-10-02 00:00:00+00', 1000) RETURNING id`,
      [session.principal, wallet],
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

describe('listPositions', () => {
  it('lists an account’s open positions from the stored valuation, with unread figures unavailable', async () => {
    const a = await openSession(reader, redis, 'did:privy:positions');
    const b = await openSession(reader, redis, 'did:privy:positions-other');
    expect((await positions(a)).positions).toEqual([]);
    await seed(a, 'a1'.repeat(20), { tick: 0, inRange: true, value: '1050.123456789' });
    const [position] = (await positions(a)).positions;
    expect(position).toMatchObject({
      id: 'base:uniswap:v3:base:0x0000000000000000000000000000000000000001:42',
      state: 'in-range',
      price: { status: 'exact', value: '2' },
      valueUsd: { status: 'exact', value: '1050.123456' },
      depositUsd: { status: 'exact', value: '1000' },
      changePercent: { status: 'exact', value: '5.0123' },
      amounts: { base: '3000000000000000', quote: '2000000000000000' },
      unclaimedUsd: { status: 'unavailable' },
      aprPercent: { status: 'unavailable' },
      liquidity: { grid: 'ticks', bars: [] },
    });
    // The range ends are USD per base token: 1.0001^∓60 token1 per token0, at token1's price of 3.
    expect(Number(position?.rangeLow?.status === 'exact' ? position.rangeLow.value : 'x')).toBeCloseTo(2.98206, 4);
    expect(Number(position?.rangeHigh?.status === 'exact' ? position.rangeHigh.value : 'x')).toBeCloseTo(3.01808, 4);
    // Another account sees none of it.
    expect((await positions(b)).positions).toEqual([]);
  });

  it('says near-edge, out-of-range and an unvalued position without inventing a value', async () => {
    const edge = await openSession(reader, redis, 'did:privy:positions-edge');
    await seed(edge, 'b2'.repeat(20), { tick: 55, inRange: true, value: '1' });
    expect((await positions(edge)).positions[0]?.state).toBe('near-edge');
    const out = await openSession(reader, redis, 'did:privy:positions-out');
    await seed(out, 'c3'.repeat(20), { tick: 100, inRange: false, value: null });
    const [position] = (await positions(out)).positions;
    expect(position).toMatchObject({
      state: 'out-of-range',
      valueUsd: { status: 'unavailable' },
      changePercent: { status: 'unavailable' },
    });
  });
});
