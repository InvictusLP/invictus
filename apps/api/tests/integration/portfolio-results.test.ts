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

// The server's clock is the real one: holdings close a few hours ago, so every period holds them.
const get = (session: Opened, path: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/v1/me/portfolio/${path}${query}`,
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });
const performance = async (session: Opened, query = '') => {
  const res = await get(session, 'performance', query);
  expect(res.statusCode, res.body).toBe(200);
  return portfolioPerformanceSchema.parse(res.json());
};
// The contract asks a history request for its cursor (the first page comes with the performance): 0 starts over.
const history = async (session: Opened, query = '') => {
  const res = await get(
    session,
    'history',
    `${query}${query.includes('cursor=') ? '' : `${query ? '&' : '?'}cursor=0`}`,
  );
  expect(res.statusCode, res.body).toBe(200);
  return portfolioHistoryPageSchema.parse(res.json());
};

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
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'Token B', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 18, 'CCC', 'Token C', 'trusted');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'anchor_tier', 'high', 1), (1, 1, 3, 3, 'anchor_tier', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing) VALUES
      (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60),
      (1, 1, 'tick', 'contract', 1, decode(lpad('2', 40, '0'), 'hex'), 2, 1, 3, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, gaps, as_of, tvl_usd) VALUES
      (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', '{}', now(), 100),
      (2, 1, 1, 1, 1, 3, 500000, 60, false, 'active', '{}', now(), 100);
    INSERT INTO market.positions (chain_no, variant_id, position_model, pool_id, position_ref, owner, status, closed_at,
        block_number)
      SELECT 1, 1, 'nft', CASE WHEN n <= 2 THEN 1 ELSE 2 END, decode(lpad(to_hex(n), 2, '0'), 'hex'),
        decode(repeat('aa', 20), 'hex'), 'closed', now(), 1 FROM generate_series(1, 30) n;`);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const wallet = async (session: Opened, address: string) =>
  (
    await owner.query<{ id: string }>(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
      [session.principal, address],
    )
  ).rows[0]?.id;
/** A closed holding of position `n`: capital 1000, net `net` (null: not valued), closed `ago` hours ago. */
const holding = (session: Opened, walletId: string | undefined, n: number, net: string | null, ago = 2) =>
  owner.query(
    `INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, closed_at, capital_usd,
        exit_usd, fees_usd, realized_usd, gas_usd, net_usd, partial)
     VALUES ($1, $2, $3, 'closed', now() - $5 * interval '1 hour' - interval '1 day', now() - $5 * interval '1 hour', 1000, 1000, 10, $4, 1, $4, false)`,
    [session.principal, walletId, n, net, ago],
  );

describe('portfolio performance and history', () => {
  it('totals the period, groups its results and counts what it touched', async () => {
    const a = await openSession(reader, redis, 'did:privy:results');
    const w = await wallet(a, 'a1'.repeat(20));
    await holding(a, w, 1, '100');
    await holding(a, w, 2, '-40');
    await holding(a, w, 3, '10');
    await holding(a, w, 4, '500', 24 * 20);
    const perf = await performance(a, '?period=7d');
    expect(perf).toMatchObject({ period: '7d', group: 'position', closedPositions: 3, openedPositions: 3 });
    expect(perf.netPnlUsd).toMatchObject({ status: 'exact', value: '70' });
    expect(perf.feesEarnedUsd).toMatchObject({ status: 'exact', value: '30' });
    expect(perf.roiPercent).toMatchObject({ status: 'exact', value: '2.3333' });
    expect(perf.winRate).toMatchObject({ status: 'exact', value: { percent: '66.6666', wins: 2, closed: 3 } });
    expect(perf.expectedValueUsd).toMatchObject({ status: 'exact', value: '23.333333' });
    expect(perf.counts).toEqual({ token: 3, pair: 2, pool: 2, position: 3 });
    expect(perf.total).toMatchObject({ closed: 3, wins: 2 });
    expect(perf.rows.map((row) => row.netUsd)).toEqual([
      expect.objectContaining({ value: '100' }),
      expect.objectContaining({ value: '10' }),
      expect.objectContaining({ value: '-40' }),
    ]);
    expect(perf.closes).toHaveLength(3);
    expect(perf.totalVolumeUsd).toMatchObject({ status: 'unavailable' });
    expect(perf.days).toEqual([]);
    expect(perf.bestDay).toBeNull();
    expect((await performance(a, '?period=30d')).closedPositions).toBe(4);

    const byPool = await performance(a, '?period=7d&group=pool');
    expect(byPool.rows.map((row) => [row.subject.kind, row.closed, (row.netUsd as { value?: string }).value])).toEqual([
      ['pool', 2, '60'],
      ['pool', 1, '10'],
    ]);
    const byPair = await history(a, '?period=7d&group=pair');
    expect(byPair.rows.map((row) => row.subject.kind)).toEqual(['pair', 'pair']);
    expect(byPair.rows[0]?.subject).toMatchObject({ kind: 'pair', chains: ['base'] });
    const byToken = await history(a, '?period=7d&group=token');
    // Token A is in every position, B in pool 1's two and C in pool 2's one.
    expect(byToken.rows.map((row) => [row.closed, (row.netUsd as { value?: string }).value])).toEqual([
      [3, '70'],
      [2, '60'],
      [1, '10'],
    ]);
    expect((await performance(a, '?period=7d&chain=base')).closedPositions).toBe(3);
  });

  it('leaves a figure unavailable when a closed position of the period is not valued', async () => {
    const a = await openSession(reader, redis, 'did:privy:results-unvalued');
    const w = await wallet(a, 'b2'.repeat(20));
    await holding(a, w, 1, '100');
    await holding(a, w, 2, null);
    const perf = await performance(a, '?period=7d');
    expect(perf.netPnlUsd).toMatchObject({ status: 'unavailable' });
    expect(perf.expectedValueUsd).toMatchObject({ status: 'unavailable' });
    expect(perf.feesEarnedUsd).toMatchObject({ status: 'exact', value: '20' });
    const byPool = await history(a, '?period=7d&group=pool');
    expect(byPool.rows[0]).toMatchObject({ partial: true, netUsd: { status: 'unavailable' }, closed: 2 });
  });

  it('pages the results, shows only the account’s own and refuses an unknown chain', async () => {
    const a = await openSession(reader, redis, 'did:privy:results-pages');
    const b = await openSession(reader, redis, 'did:privy:results-other');
    const w = await wallet(a, 'c3'.repeat(20));
    for (let n = 1; n <= 28; n++) await holding(a, w, n, String(n));
    const first = await history(a, '?period=7d');
    expect(first.rows).toHaveLength(25);
    expect(first.nextCursor).toBe('25');
    expect(first.rows[0]?.netUsd).toMatchObject({ value: '28' });
    const second = await history(a, '?period=7d&cursor=25');
    expect(second.rows.map((row) => (row.netUsd as { value?: string }).value)).toEqual(['3', '2', '1']);
    expect(second.nextCursor).toBeNull();
    expect((await history(b, '?period=7d')).rows).toEqual([]);
    expect((await performance(b, '?period=7d')).closedPositions).toBe(0);
    expect((await get(a, 'history', '?chain=solana&cursor=0')).statusCode).toBe(404);
    expect((await get(a, 'history', '?cursor=zzz')).statusCode).toBe(400);
  });
});
