import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { systemClock } from '@invictus/observability';
import { swapQuoteSchema } from '@invictus/schemas';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const quoteUrl = (pool: number, query = 'amount=1000000000000000') =>
  `/v1/pools/base/uniswap/v3/base/${address(pool)}/swap-quote?${query}`;

let readCount = 0;
let readGate: Promise<void> | undefined;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 8, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));

  const trackedPool = {
    query: async (sql: unknown, params?: unknown[]) => {
      if (typeof sql === 'string' && sql.includes('ps.sqrt_price')) {
        readCount++;
        if (readGate) await readGate;
      }
      return (reader.query as (q: unknown, p?: unknown[]) => Promise<unknown>)(sql, params);
    },
  } as unknown as pg.Pool;

  app = await buildServer({
    ...serverBase,
    settings: () => ({
      ...defaultSettings,
      'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
    }),
    kind: 'public',
    services: { pool: trackedPool, redis, ping: async () => true } as unknown as Services,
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
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, fee_category, fee_category_at) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A', 'mid', now()),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'Token B', 'mid', now());
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing) VALUES
      (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 3000000, 60),
      (1, 1, 'tick', 'contract', 1, decode(lpad('2', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 3000000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, gaps, as_of) VALUES
      (1, 1, 1, 1, 1, 2, 3000000, 60, false, 'active', '{}', now()),
      (2, 1, 1, 1, 1, 2, 3000000, 60, false, 'active', '{}', now());
    INSERT INTO market.pool_state (pool_id, block_number, block_time, fee_ppb, sqrt_price, tick, liquidity, revision)
      SELECT pool_id, 100, now(), 3000000, 79228162514264337593543950336, 0, 1000000000000000000, 1
      FROM market.pools;
    INSERT INTO market.pool_depth (pool_id, grid, active_id, block_number, points, revision)
      VALUES (1, 'ticks', 0, 100, '[{"tick": -60000, "net": "1000000000000000000"}, {"tick": 60000, "net": "-1000000000000000000"}]', 1);
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at, revision)
      VALUES (1, 2, 'exact', now(), 1), (2, 1, 'exact', now(), 1);
  `);
  // A quote's version holds a five-second bucket of the clock: a burst across its edge would compute twice.
  vi.spyOn(systemClock, 'now').mockReturnValue(Date.now());
});

afterAll(async () => {
  vi.restoreAllMocks();
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('quoteSwap coalescing and keying', () => {
  it('coalesces a burst of 100 identical quoteSwap requests into one computation', async () => {
    readCount = 0;
    let release!: () => void;
    readGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const pending = Array.from({ length: 100 }, () => app.inject(quoteUrl(1, 'amount=1000000000000000&sell=base')));
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    readGate = undefined;

    const responses = await Promise.all(pending);
    expect(readCount).toBe(1);
    const firstBody = swapQuoteSchema.parse(responses[0]?.json());
    const firstEtag = responses[0]?.headers.etag;
    expect(firstBody.pays.units).toBe('1000000000000000');
    expect(firstBody.receives.units).toMatch(/^\d+$/);
    for (const res of responses) {
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe(firstEtag);
      expect(res.json()).toEqual(firstBody);
    }
  });

  it('never shares an answer across different amount or sell side', async () => {
    const baseSmall = await app.inject(quoteUrl(1, 'amount=2000000000000000&sell=base'));
    const baseLarge = await app.inject(quoteUrl(1, 'amount=5000000000000000&sell=base'));
    const quoteSide = await app.inject(quoteUrl(1, 'amount=2000000000000000&sell=quote'));

    expect(baseSmall.statusCode).toBe(200);
    expect(baseLarge.statusCode).toBe(200);
    expect(quoteSide.statusCode).toBe(200);

    const a = swapQuoteSchema.parse(baseSmall.json());
    const b = swapQuoteSchema.parse(baseLarge.json());
    const c = swapQuoteSchema.parse(quoteSide.json());

    expect(baseSmall.headers.etag).not.toBe(baseLarge.headers.etag);
    expect(baseSmall.headers.etag).not.toBe(quoteSide.headers.etag);
    expect(a.receives.units).not.toBe(b.receives.units);
    expect(a.pays.token.symbol).not.toBe(c.pays.token.symbol);
  });

  it('recomputes immediately when the observed block and revision advance', async () => {
    const before = await app.inject(quoteUrl(1, 'amount=3000000000000000&sell=base'));
    expect(before.statusCode).toBe(200);
    const beforeBody = swapQuoteSchema.parse(before.json());

    await owner.query(`
      UPDATE market.pool_state
      SET block_number = 101, revision = 2, sqrt_price = 79228162514264337593543950336 * 2, tick = 13863
      WHERE pool_id = 1
    `);

    const after = await app.inject(quoteUrl(1, 'amount=3000000000000000&sell=base'));
    expect(after.statusCode).toBe(200);
    const afterBody = swapQuoteSchema.parse(after.json());

    expect(after.headers.etag).not.toBe(before.headers.etag);
    expect(afterBody.receives.units).not.toBe(beforeBody.receives.units);
  });

  it('evicts failed promises so a retry succeeds once the pool data is ready', async () => {
    const failed = await app.inject(quoteUrl(2, 'amount=1000000000000000&sell=base'));
    expect(failed.statusCode).toBe(503);
    expect(failed.headers['cache-control']).toBe('no-store');

    await owner.query(`
      INSERT INTO market.pool_depth (pool_id, grid, active_id, block_number, points, revision)
      VALUES (2, 'ticks', 0, 100, '[{"tick": -60000, "net": "1000000000000000000"}, {"tick": 60000, "net": "-1000000000000000000"}]', 1)
    `);

    const retried = await app.inject(quoteUrl(2, 'amount=1000000000000000&sell=base'));
    expect(retried.statusCode).toBe(200);
    const body = swapQuoteSchema.parse(retried.json());
    expect(body.receives.units).toMatch(/^\d+$/);
  });

  it('bounds distinct concurrent in-flight builds with api.cache.maxInFlight while coalescing identical ones', async () => {
    const boundedApp = await buildServer({
      ...serverBase,
      settings: () => ({
        ...defaultSettings,
        'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
        'api.cache': { ...defaultSettings['api.cache'], maxInFlight: 1 },
      }),
      kind: 'public',
      services: {
        pool: {
          query: async (sql: unknown, params?: unknown[]) => {
            if (typeof sql === 'string' && sql.includes('ps.sqrt_price') && readGate) await readGate;
            return (reader.query as (q: unknown, p?: unknown[]) => Promise<unknown>)(sql, params);
          },
        } as unknown as pg.Pool,
        redis,
        ping: async () => true,
      } as unknown as Services,
      log: silentLog,
      lifecycle: { draining: false },
    });

    try {
      let release!: () => void;
      readGate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const same = Array.from({ length: 10 }, () =>
        boundedApp.inject(quoteUrl(1, 'amount=7000000000000000&sell=base')),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));

      const overflow = await boundedApp.inject(quoteUrl(1, 'amount=8000000000000000&sell=base'));
      expect(overflow.statusCode).toBe(503);
      expect(overflow.headers['retry-after']).toBe('1');
      expect(overflow.headers['cache-control']).toBe('no-store');

      release();
      readGate = undefined;

      const settled = await Promise.all(same);
      for (const res of settled) expect(res.statusCode).toBe(200);
    } finally {
      readGate = undefined;
      await boundedApp.close();
    }
  });
});
