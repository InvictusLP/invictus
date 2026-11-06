import { depthSchema } from '@invictus/contracts';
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

const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const depthOf = async (pool: number) => app.inject(`/v1/pools/base/uniswap/v3/base/${address(pool)}/depth`);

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
  // Tokens 1 and 2 have 18 decimals, so the price at tick 0 is 1. Pool 1 prices token0 (1) in token2 and token2 is
  // worth 2 USD; pool 2 prices token1 (3) in token0 (1), which has no price; pool 3 has no stored distribution.
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'Token B'),
      (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 18, 'CCC', 'Token C');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1), (1, 1, 3, 1, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing) VALUES
      (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60),
      (1, 1, 'tick', 'contract', 1, decode(lpad('2', 40, '0'), 'hex'), 2, 1, 3, 'fixed', 500000, 60),
      (1, 1, 'tick', 'contract', 1, decode(lpad('3', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, gaps, as_of) VALUES
      (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', '{}', now()),
      (2, 1, 1, 1, 3, 1, 500000, 60, false, 'active', '{}', now()),
      (3, 1, 1, 1, 1, 2, 500000, 60, false, 'active', '{}', now());
    INSERT INTO market.pool_state (pool_id, block_number, block_time, sqrt_price, tick, liquidity)
      SELECT pool_id, 1, now(), 79228162514264337593543950336 + 10::numeric ^ 22, 0, 1000000000000000000 FROM market.pools WHERE pool_id <= 2;
    INSERT INTO market.pool_depth (pool_id, grid, active_id, block_number, points)
      SELECT pool_id, 'ticks', 0, 1, '[{"tick": -200, "net": "1000000000000000000"}, {"tick": 200, "net": "-1000000000000000000"}]'
      FROM market.pools WHERE pool_id <= 2;
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at) VALUES (2, 2, 'exact', now());
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('getPoolDepth', () => {
  it('bins a pool priced in token1 around its price, token1 below it and token0 above, valued in dollars', async () => {
    const res = await depthOf(1);
    expect(res.statusCode).toBe(200);
    const depth = depthSchema.parse(res.json());
    expect(depth.grid).toBe('ticks');
    expect(Number(depth.price)).toBeCloseTo(1, 6);
    expect(depth.bins).toHaveLength(141);
    expect(depth.active).toBe(70);
    const lows = depth.bins.map((bin) => Number(bin.low));
    expect(lows).toEqual([...lows].sort((a, b) => a - b));
    const [below, at, above] = [depth.bins[69], depth.bins[70], depth.bins[71]];
    expect(BigInt(below?.base ?? 1)).toBe(0n);
    expect(BigInt(below?.quote ?? 0)).toBeGreaterThan(0n);
    expect(BigInt(at?.base ?? 0)).toBeGreaterThan(0n);
    expect(BigInt(at?.quote ?? 0)).toBeGreaterThan(0n);
    expect(BigInt(above?.quote ?? 1)).toBe(0n);
    expect(BigInt(above?.base ?? 0)).toBeGreaterThan(0n);
    expect(at?.valueUsd.status).toBe('exact');
    // Outside the position's ticks (-200, 200) nothing is held.
    expect(depth.bins[0]?.base).toBe('0');
    expect(depth.bins[0]?.valueUsd.status).toBe('exact');
    expect(Number(depth.bins[0]?.valueUsd.status === 'exact' ? depth.bins[0].valueUsd.value : 1)).toBe(0);
  });

  it('reads a pool priced the other way round in ascending pool price, with the unavailable value its quote price gives', async () => {
    const depth = depthSchema.parse((await depthOf(2)).json());
    expect(depth.bins).toHaveLength(141);
    expect(depth.active).toBe(70);
    const lows = depth.bins.map((bin) => Number(bin.low));
    expect(lows).toEqual([...lows].sort((a, b) => a - b));
    // The base token is token1: the pool holds it below the price in tick terms, so above the pool price here.
    expect(BigInt(depth.bins[69]?.base ?? 1)).toBe(0n);
    expect(BigInt(depth.bins[71]?.base ?? 0)).toBeGreaterThan(0n);
    expect(depth.bins[70]?.valueUsd.status).toBe('unavailable');
  });

  it('answers 503 for a pool whose distribution is not stored and 404 for no pool', async () => {
    expect((await depthOf(3)).statusCode).toBe(503);
    expect((await depthOf(9)).statusCode).toBe(404);
  });
});
