import { operations } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const old = `/v1/pools/base/uniswap/v3/base/0x${'00'.repeat(19)}01`;
const young = `/v1/pools/base/uniswap/v3/base/0x${'00'.repeat(19)}02`;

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
  // Pool 1 is ten days old, pool 2 ten minutes old. Pool 1 has a measured zero volume in its 5m window.
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 6, 'BBB', 'Token B');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing, created_on_chain_at)
      VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('01', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60,
                now() - interval '10 days'),
             (1, 1, 'tick', 'contract', 1, decode(lpad('02', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60,
                now() - interval '10 minutes');
    INSERT INTO market.pool_windows (pool_id, timeframe, chain_no, price_change_pct, volume_usd, tvl_usd, fee_apr, swaps,
        buys, net_flow_usd, volatility_pct, active_tvl_usd, traders_low, traders_high, block_number, as_of)
      SELECT p.pool_id, f.timeframe, 1, 1.5, f.volume, 1000, 12.5, 10, 4, -20, 3.25, 800, 3, 5, 1, now()
      FROM market.pools p, (VALUES ('5m', 0), ('1h', 50), ('1d', 500)) AS f(timeframe, volume);
    INSERT INTO market.pool_days (pool_id, day, tvl_usd, volume_usd, fees_usd)
      SELECT 1, date_trunc('day', now() at time zone 'utc') at time zone 'utc' - interval '1 day', 1000, 400, 1.2;
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const schemaOf = (id: string) => operations.find(({ operationId }) => operationId === id)?.response.schema;

describe.each([
  ['getPoolStats', 'stats'],
  ['getPoolAnalytics', 'analytics'],
])('%s', (id, leaf) => {
  it('answers in its registry schema', async () => {
    const res = await app.inject(`${old}/${leaf}`);
    expect(res.statusCode).toBe(200);
    expect(schemaOf(id)?.safeParse(res.json()).success).toBe(true);
  });

  it.each([
    ['an unknown pool', `/v1/pools/base/uniswap/v3/base/0x${'00'.repeat(19)}09`],
    ['an unknown deployment', `/v1/pools/base/uniswap/v3/nowhere/0x${'00'.repeat(19)}01`],
    ['a key that is not an address', '/v1/pools/base/uniswap/v3/base/not-a-key'],
    ['a Solana key on an EVM chain', '/v1/pools/base/uniswap/v3/base/11111111111111111111111111111111'],
  ])('is a 404 for %s', async (_, url) => {
    expect((await app.inject(`${url}/${leaf}`)).statusCode).toBe(404);
  });
});

describe('getPoolStats', () => {
  it('keeps a measured zero and gives each window its own figures', async () => {
    const body = (await app.inject(`${old}/stats`)).json();
    expect(body.windows.map((w: { window: string }) => w.window)).toEqual(['5m', '1h', '24h']);
    expect(body.windows[0].volumeUsd).toMatchObject({ status: 'exact', value: '0' });
    expect(body.windows[2].volumeUsd).toMatchObject({ status: 'exact', value: '500' });
    expect(body.windows[2].swaps).toMatchObject({ status: 'exact', value: { total: 10, buys: 4 } });
    expect(body.traders24h).toMatchObject({ status: 'exact', value: { low: 3, high: 5 } });
  });

  it('answers a window longer than the pool is old unavailable, never partial', async () => {
    const body = (await app.inject(`${young}/stats`)).json();
    expect(body.windows[0].volumeUsd.status).toBe('exact');
    expect(body.windows[1].volumeUsd).toMatchObject({ status: 'unavailable' });
    expect(body.windows[2].volumeUsd).toMatchObject({ status: 'unavailable' });
    expect(body.activeTvlUsd.status).toBe('unavailable');
  });
});

describe('getPoolAnalytics', () => {
  it('lists every day, with a gap for a day without a stored value', async () => {
    const body = (await app.inject(`${old}/analytics`)).json();
    expect(body.windowDays).toBe(30);
    expect(body.feesUsd).toHaveLength(30);
    expect(body.feesUsd.at(-2)).toMatchObject({ value: { status: 'exact', value: '1.2' } });
    expect(body.feesUsd.at(-1).value.status).toBe('unavailable');
    expect(body.feesUsd[0].value).toMatchObject({ status: 'unavailable', reason: 'no value stored for this day' });
    expect(body.volumeToTvl).toMatchObject({ status: 'exact', value: '0.500000' });
    expect(body.feeAprPercent).toMatchObject({ status: 'exact', value: '12.5' });
  });
});

describe('quoteSwap', () => {
  it('answers 400 for an amount that is not base units, and 404 for an unknown pool, before any math', async () => {
    expect((await app.inject(`${old}/swap-quote?amount=1.5`)).statusCode).toBe(400);
    expect((await app.inject(`${old}/swap-quote`)).statusCode).toBe(400);
    expect(
      (await app.inject(`/v1/pools/base/uniswap/v3/base/0x${'00'.repeat(19)}09/swap-quote?amount=1000`)).statusCode,
    ).toBe(404);
  });

  it('answers 404 for a pool the cards do not list, never a guess; the math is covered in reads/swap-quote.test.ts', async () => {
    const res = await app.inject(`${old}/swap-quote?amount=1000000000000000000`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'not_found' });
  });
});
