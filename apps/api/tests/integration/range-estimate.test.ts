import { rangeEstimateSchema } from '@invictus/contracts';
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
const estimateOf = async (pool: number, search = 'low=0.9&high=1.1&lookbackDays=1') =>
  app.inject(`/v1/pools/base/uniswap/v3/base/${address(pool)}/range-estimate?${search}`);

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
    -- Pool 1: a swap before the one-day window and two inside it, one with no stored liquidity on pool 2.
    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
        event_index, pool_id, amount0, amount1, sqrt_price, tick, liquidity, decoder_rev) VALUES
      (1, now() - interval '3 days', decode(repeat('01', 32), 'hex'), decode(repeat('a1', 32), 'hex'), 0, 1, 0, 0, 1,
        1000, -990, 79228162514264337593543950336, 0, 1000000000000000000000, 1),
      (1, now() - interval '10 hours', decode(repeat('02', 32), 'hex'), decode(repeat('a2', 32), 'hex'), 0, 2, 0, 0, 1,
        1000000000000000000, -990000000000000000, 79228162514264337593543950336, 0, 1000000000000000000000, 1),
      (1, now() - interval '5 hours', decode(repeat('03', 32), 'hex'), decode(repeat('a3', 32), 'hex'), 0, 3, 0, 0, 1,
        1000000000000000000, -990000000000000000, 79228162514264337593543950336, 0, 1000000000000000000000, 1),
      (1, now() - interval '3 days', decode(repeat('04', 32), 'hex'), decode(repeat('b1', 32), 'hex'), 0, 1, 0, 0, 2,
        1000, -990, 79228162514264337593543950336, 0, 1000000000000000000000, 1),
      (1, now() - interval '5 hours', decode(repeat('05', 32), 'hex'), decode(repeat('b2', 32), 'hex'), 0, 3, 0, 0, 2,
        1000000000000000000, -990000000000000000, 79228162514264337593543950336, 0, NULL, 1);
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('estimatePoolRange', () => {
  it('replays the stored swaps of the window over the range', async () => {
    const res = await estimateOf(1);
    expect(res.statusCode).toBe(200);
    const estimate = rangeEstimateSchema.parse(res.json());
    expect(estimate).toMatchObject({ label: 'estimate from past data', lookbackDays: 1, low: '0.9', high: '1.1' });
    expect(estimate.inRangePercent).toMatchObject({ status: 'exact', value: '100.0000' });
    expect(estimate.feeAprPercent.status).toBe('exact');
    if (estimate.feeAprPercent.status === 'exact') expect(Number(estimate.feeAprPercent.value)).toBeGreaterThan(0);
  });

  it('is unavailable for the figures when a swap of the window has no stored liquidity', async () => {
    const estimate = rangeEstimateSchema.parse((await estimateOf(2)).json());
    expect(estimate.feeAprPercent).toMatchObject({ status: 'unavailable' });
    expect(estimate.inRangePercent.status).toBe('unavailable');
  });

  it('refuses a reversed range with 400, a window beyond the kept swaps as unavailable, and an unknown pool', async () => {
    expect((await estimateOf(1, 'low=2&high=1')).statusCode).toBe(400);
    expect(
      rangeEstimateSchema.parse((await estimateOf(1, 'low=0.9&high=1.1&lookbackDays=31')).json()).feeAprPercent,
    ).toMatchObject({ status: 'unavailable' });
    expect((await estimateOf(9)).statusCode).toBe(404);
  });
});
