import { portfolioCalendarSchema } from '@invictus/contracts';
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

const get = async (session: Opened, query = '') =>
  app.inject({
    method: 'GET',
    url: `/v1/me/portfolio/calendar${query}`,
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });
const calendar = async (session: Opened, query = '') => {
  const res = await get(session, query);
  expect(res.statusCode, res.body).toBe(200);
  return portfolioCalendarSchema.parse(res.json());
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

/** A wallet, a closed holding in October 2026 and the rollup of three days, for an account. */
const seed = async (session: Opened, address: string, partialDay = false, totals = true) => {
  const wallet = (
    await owner.query<{ id: string }>(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
      [session.principal, address],
    )
  ).rows[0]?.id;
  await owner.query(
    `INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, closed_at, capital_usd, exit_usd,
        fees_usd, realized_usd, gas_usd, net_usd, partial)
     VALUES ($1, $2, 1, 'closed', '2026-10-02 00:00:00+00', '2026-10-05 12:00:00+00', 1000, 1100, 30, 130, 5, 125, false)`,
    [session.principal, wallet],
  );
  await owner.query(
    `INSERT INTO portfolio.days (principal_id, chain_no, day, realized_usd, fees_usd, volume_usd, closed, partial) VALUES
       ($1, NULL, '2026-10-05', 130, 30, 2000, 1, false), ($1, NULL, '2026-10-06', -20, 1, 500, 1, $2),
       ($1, NULL, '2026-11-01', 7, 1, 10, 0, false)`,
    [session.principal, partialDay],
  );
  if (totals)
    await owner.query(
      "INSERT INTO portfolio.totals (principal_id, chain_no, net_usd, as_of) VALUES ($1, NULL, 105, '2026-11-02 00:00:00+00')",
      [session.principal],
    );
};

describe('getPortfolioCalendar', () => {
  it('answers the days of the month, their totals and the closed positions, as stored', async () => {
    const a = await openSession(reader, redis, 'did:privy:calendar');
    await seed(a, 'a1'.repeat(20));
    const october = await calendar(a, '?month=2026-10');
    expect(october.days.map((d) => d.day)).toEqual(['2026-10-05', '2026-10-06']);
    expect(october.days[0]?.result).toEqual({
      status: 'exact',
      value: { realizedUsd: '130', feesUsd: '30', volumeUsd: '2000', closed: 1 },
      observedAt: Date.parse('2026-11-02T00:00:00Z') / 1000,
    });
    expect(october.totals).toMatchObject({ profitDays: 1, lossDays: 1 });
    expect(october.totals.realizedUsd).toMatchObject({ status: 'exact', value: '110' });
    expect(october.totals.volumeUsd).toMatchObject({ status: 'exact', value: '2500' });
    expect(october.firstMonth).toBe('2026-10');
    const [closed] = october.closed;
    expect(closed).toMatchObject({ closed: 1, wins: 1, partial: false });
    expect(closed?.key).toBe('base:uniswap:v3:base:0x0000000000000000000000000000000000000001:42');
    expect(closed?.subject).toMatchObject({ kind: 'position', id: closed?.key, heldSeconds: 3.5 * 86_400 });
    expect(closed?.netPercent).toMatchObject({ status: 'exact', value: '12.5000' });
    expect(closed?.feesPercent).toMatchObject({ status: 'exact', value: '3.0000' });
    expect((await calendar(a, '?month=2026-09')).closed).toEqual([]);
    expect((await calendar(a, '?month=2026-09')).days).toEqual([]);
  });

  it('uses UTC month boundaries with a non-UTC reader session', async () => {
    expect((await reader.query('SHOW TIME ZONE')).rows[0]?.TimeZone).toBe('America/Los_Angeles');
    const a = await openSession(reader, redis, 'did:privy:calendar-boundaries');
    await seed(a, 'e5'.repeat(20));
    for (const [closedAt, month] of [
      ['2026-09-30 23:59:59.999999+00', '2026-09'],
      ['2026-10-01 00:00:00+00', '2026-10'],
      ['2026-10-31 23:59:59.999999+00', '2026-10'],
      ['2026-11-01 00:00:00+00', '2026-11'],
    ]) {
      await owner.query(
        "UPDATE portfolio.holdings SET opened_at = '2026-09-01 00:00:00+00', closed_at = $1 WHERE principal_id = $2",
        [closedAt, a.principal],
      );
      for (const requested of ['2026-09', '2026-10', '2026-11']) {
        expect((await calendar(a, `?month=${requested}`)).closed, closedAt).toHaveLength(requested === month ? 1 : 0);
      }
    }
  });

  it('states a day with an unvalued amount, and every total without the rollup, as unavailable', async () => {
    const a = await openSession(reader, redis, 'did:privy:calendar-partial');
    await seed(a, 'b2'.repeat(20), true, false);
    const october = await calendar(a, '?month=2026-10');
    expect(october.days[0]?.result).toMatchObject({ status: 'unavailable', reason: 'the rollup is not built yet' });
    expect(october.totals.realizedUsd).toMatchObject({ status: 'unavailable' });
    const c = await openSession(reader, redis, 'did:privy:calendar-partial-2');
    await seed(c, 'c3'.repeat(20), true);
    const withTotals = await calendar(c, '?month=2026-10');
    expect(withTotals.days[1]?.result).toMatchObject({
      status: 'unavailable',
      reason: 'an amount of the day could not be valued',
    });
    expect(withTotals.totals.realizedUsd).toMatchObject({ status: 'unavailable' });
  });

  it('shows only the account’s own results, refuses a bad month and an unknown chain', async () => {
    const a = await openSession(reader, redis, 'did:privy:calendar-own');
    const b = await openSession(reader, redis, 'did:privy:calendar-other');
    await seed(a, 'd4'.repeat(20));
    const none = await calendar(b, '?month=2026-10');
    expect(none.days).toEqual([]);
    expect(none.closed).toEqual([]);
    expect(none.firstMonth).toBeNull();
    expect((await get(a, '?month=2026-13')).statusCode).toBe(400);
    expect((await get(a, '?month=26-10')).statusCode).toBe(400);
    expect((await get(a, '?chain=solana&month=2026-10')).statusCode).toBe(404);
    expect((await calendar(a, '?chain=base&month=2026-10')).closed).toHaveLength(1);
    expect((await calendar(a, '?chain=ethereum&month=2026-10')).closed).toEqual([]);
  });
});
