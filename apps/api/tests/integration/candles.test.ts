import { candlePageSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { readUsdModel } from '../../src/live/usd.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

const T0 = 1_700_006_400;
let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = new pg.Pool({ connectionString: database.url, max: 2 });
  reader = new pg.Pool({ connectionString: database.url, max: 4, options: '-c role=api' });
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
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 6, 'BBB', 'Token B');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals) VALUES
      (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 18);
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1), (1, 1, 3, 3, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (1, 1, 'tick', 'contract', 1, decode(repeat('00', 19) || '01', 'hex'), 1, 1, 2, 'fixed', 500000, 60),
             (1, 1, 'tick', 'contract', 1, decode(repeat('00', 19) || '02', 'hex'), 2, 1, 3, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, as_of)
      VALUES (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', now()),
             (2, 1, 1, 1, 1, 3, 500000, 60, false, 'active', now());
    INSERT INTO market.candles_htf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0,
        volume1, volume_usd, token0_open_usd, token0_high_usd, token0_low_usd, token0_close_usd, token1_open_usd,
        token1_high_usd, token1_low_usd, token1_close_usd, usd_coverage, trades)
      VALUES (1, '1h', to_timestamp(${T0}), 'swap', 'complete', 2, 4, 2, 3, 10, 20, 5, 7, 9, 7, 8, 1, 1, 1, 1, 'complete', 3),
             (1, '1h', to_timestamp(${T0 + 3 * 3600}), 'swap', 'complete', 3, 5, 1, 4, 10, 20, 5, 8, 9, 6, 7, 1, 1, 1, 1, 'complete', 2);
    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
        event_index, pool_id, amount0, amount1, sqrt_price, decoder_rev)
      VALUES (1, to_timestamp(${T0 + 1}), decode(repeat('aa', 32), 'hex'), decode(repeat('01', 32), 'hex'), 0, 1, 0, 0, 1,
              -5, 7, ${2n ** 96n}, 1),
             (1, to_timestamp(${T0 + 3}), decode(repeat('ab', 32), 'hex'), decode(repeat('02', 32), 'hex'), 0, 2, 0, 0, 1,
              5, -7, ${2n ** 97n}, 1);
    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
        event_index, pool_id, amount0, amount1, sqrt_price, decoder_rev)
      SELECT 1, to_timestamp(${T0 + 400}), decode(repeat('cc', 32), 'hex'), decode(repeat('03', 32), 'hex'), i, 3, 0, i,
             1, -5, 7, ${2n ** 96n}, 1
      FROM generate_series(1, ${defaultSettings['api.market'].secondsMaxSwaps + 1}) i;
    INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis)
      VALUES (1, '1h', to_timestamp(${T0}), to_timestamp(${T0 + 8 * 3600}), 'swap'),
             (1, '1m', to_timestamp(${T0}), to_timestamp(${T0 + 600}), 'swap');
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const URL = '/v1/pools/base/uniswap/v3/base/0x0000000000000000000000000000000000000001/candles';

describe('readUsdModel', () => {
  it('names the quote token and the decimals of a tick pool', async () => {
    expect(await readUsdModel(reader, '1')).toEqual({
      quoteToken: '2',
      quoteIsToken0: false,
      decimals0: 18,
      decimals1: 6,
    });
    expect(await readUsdModel(reader, '999')).toBeUndefined();
    // A card naming a quote token that is not one of the pool's tokens values nothing.
    await owner.query('UPDATE market.pool_cards SET quote_token_id = 2 WHERE pool_id = 2');
    expect(await readUsdModel(reader, '2')).toBeUndefined();
    await owner.query('UPDATE market.pool_cards SET quote_token_id = 3 WHERE pool_id = 2');
  });
});

describe('listPoolCandles seconds', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: (T0 + 700) * 1000 }));
  afterEach(() => void vi.useRealTimers());

  it('builds 5s candles from the pool swaps, with no USD value', async () => {
    const res = await app.inject(`${URL}?interval=5s&before=${T0 + 10}&limit=2`);
    expect(res.statusCode).toBe(200);
    const page = candlePageSchema.parse(res.json());
    expect(page.items).toEqual([
      expect.objectContaining({
        time: T0,
        kind: 'traded',
        open: '1000000000000.000000000000000000',
        high: '4000000000000.000000000000000000',
        close: '4000000000000.000000000000000000',
        volumeUsd: { status: 'unavailable', reason: expect.any(String) },
      }),
      { time: T0 + 5, kind: 'no_trades', coverage: 'complete' },
    ]);
  });

  it('moves past a bucket with more swaps than a page may read, as missing', async () => {
    const page = candlePageSchema.parse((await app.inject(`${URL}?interval=5s&before=${T0 + 405}&limit=1`)).json());
    expect(page.items).toEqual([{ time: T0 + 400, kind: 'missing', coverage: 'missing', reason: 'no-data' }]);
    expect(page.older).toBe(T0 + 400);
  });

  it('reads swaps and coverage in one repeatable-read transaction', async () => {
    const spy = vi.spyOn(pg.Client.prototype, 'query');
    // A limit no other test uses, so the answer is not one the cache kept.
    await app.inject(`${URL}?interval=5s&before=${T0 + 10}&limit=3`);
    const sql = spy.mock.calls.map(([text]) => (typeof text === 'string' ? text : '')).filter(Boolean);
    spy.mockRestore();
    const begin = sql.findIndex((text) => text.startsWith('BEGIN ISOLATION LEVEL REPEATABLE READ'));
    const commit = sql.indexOf('COMMIT');
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(sql.slice(begin, commit).filter((text) => /market\.(swaps|candle_coverage)/.test(text))).toHaveLength(2);
  });

  it('answers USD seconds as missing, never at a made-up price', async () => {
    const page = candlePageSchema.parse(
      (await app.inject(`${URL}?interval=1s&unit=usd&before=${T0 + 4}&limit=4`)).json(),
    );
    expect(page.usdCoverage).toBe('none');
    expect(page.items.some((item) => item.kind === 'traded')).toBe(false);
  });
});

describe('listPoolCandles', () => {
  it('folds the stored 1h rows into 4h candles, in the registry schema', async () => {
    const res = await app.inject(`${URL}?interval=4h&before=${T0 + 8 * 3600}`);
    expect(res.statusCode).toBe(200);
    const page = candlePageSchema.parse(res.json());
    expect(page.items).toEqual([
      expect.objectContaining({
        time: T0,
        kind: 'traded',
        coverage: 'complete',
        open: '2.000000000000000000',
        high: '5.000000000000000000',
        low: '1.000000000000000000',
        close: '4.000000000000000000',
      }),
      { time: T0 + 4 * 3600, kind: 'no_trades', coverage: 'complete' },
    ]);
    expect(page.older).toBeNull();
  });

  it('prices in USD from the base token, and leaves out a bucket before the pool history', async () => {
    const page = (await app.inject(`${URL}?interval=1h&unit=usd&before=${T0 + 3600}&limit=5`)).json();
    expect(page.usdCoverage).toBe('complete');
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ kind: 'traded', open: '7.000000000000000000' });
  });

  it('answers a `before` in the future as the newest page', async () => {
    const newest = (await app.inject(`${URL}?interval=1d&limit=2`)).json();
    const future = (await app.inject(`${URL}?interval=1d&limit=2&before=${2 ** 31}`)).json();
    expect(future.items).toEqual(newest.items);
  });

  it('answers 503, not 404, for a stored pool whose token has no symbol yet', async () => {
    const res = await app.inject(`${URL.replace('0001', '0002')}?interval=1h`);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: 503 });
  });

  it('answers 404 for an unknown pool', async () => {
    const res = await app.inject(`${URL.replace('0001', '0003')}?interval=1h`);
    expect(res.statusCode).toBe(404);
  });
});
