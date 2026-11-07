import { searchResultSchema } from '@invictus/contracts';
import { searchBudgetKey, searchMarkKey } from '@invictus/contracts/internal';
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

const POOL_ADDRESS = `0x${'0'.repeat(39)}1`;
const TOKEN_ADDRESS = `0x${'11'.repeat(20)}`;
const SEARCH_REDIS_DB = 15;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  // The one Redis serves every file of the run: this file flushes what it counts, so it keeps to a database of its own.
  redis = new Redis(inject('redisUrl'), { db: SEARCH_REDIS_DB });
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
  // Pool 1 AAA/BBB (stale), pool 2 AAA/CCC (fresh), pool 3 DDD/BBB (no liquidity stored, fresh), pool 4 (the deepest and
  // stale, but its base token has no symbol or name, so no hit can show it).
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 6, 'BBB', 'Token B'),
      (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 6, 'CCC', 'Token C'),
      (1, 'evm', 'erc20', decode(repeat('44', 20), 'hex'), 6, 'DDD', 'Token D'),
      (1, 'evm', 'erc20', decode(repeat('55', 20), 'hex'), 18, NULL, NULL);
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1), (1, 1, 3, 3, 'address_order', 'high', 1),
             (1, 2, 4, 2, 'address_order', 'high', 1), (1, 1, 5, 1, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60),
             (1, 1, 'tick', 'contract', 1, decode(lpad('2', 40, '0'), 'hex'), 2, 1, 3, 'fixed', 500000, 60),
             (1, 1, 'tick', 'contract', 1, decode(lpad('3', 40, '0'), 'hex'), 3, 4, 2, 'fixed', 500000, 60),
             (1, 1, 'tick', 'contract', 1, decode(lpad('4', 40, '0'), 'hex'), 4, 1, 5, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, price_usd, tvl_usd, liquidity, gaps, as_of) VALUES
      (1, 1, 1, 1, 1, 2, 500000, 60, false, 1.5, 900, 'active', '{}', now() - interval '2 hours'),
      (2, 1, 1, 1, 1, 3, 500000, 60, false, 1.5, 100, 'active', '{}', now()),
      (3, 1, 1, 1, 4, 2, 500000, 60, false, 1.5, NULL, 'active', '{"tvl_usd": "no liquidity data"}', now()),
      (4, 1, 1, 1, 5, 1, 500000, 60, false, 1.5, 9999, 'active', '{}', now() - interval '2 hours');
    INSERT INTO market.pool_windows (pool_id, timeframe, chain_no, volume_usd, volume_prev_usd, fee_apr, block_number, as_of)
      VALUES (1, '1h', 1, 7, 5, NULL, 1, now()), (1, '1d', 1, 70, 50, 12, 1, now());
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

type Hit = {
  identity: { poolKey: { value: string } };
  matched: string;
  tvlUsd: { status: string };
  volumeUsd: unknown;
};
const search = async (query: string, headers: Record<string, string> = {}) => {
  const res = await app.inject({ url: `/v1/search?${query}`, headers });
  expect(res.statusCode, res.body).toBe(200);
  return searchResultSchema.parse(res.json()).pools as unknown as Hit[];
};
const keys = (hits: Hit[]) => hits.map((hit) => Number(BigInt(hit.identity.poolKey.value)));

describe('searchPools', () => {
  it('opens with the deepest pools, one missing figure last, and shows the hour volume', async () => {
    const hits = await search('');
    expect(keys(hits)).toEqual([1, 2, 3]);
    expect(hits[0]?.volumeUsd).toMatchObject({ status: 'exact', value: '7' });
    expect(hits[2]?.tvlUsd.status).toBe('unavailable');
  });

  it('finds a pair by symbols in either separator, and a symbol by its best match first', async () => {
    expect(keys(await search('q=aaa%2Fccc'))).toEqual([2]);
    expect(keys(await search('q=AAA%20BBB'))).toEqual([1]);
    expect(keys(await search('q=bbb'))).toEqual([1, 3]);
  });

  it('takes % and _ literally and finds nothing for text that matches none', async () => {
    expect(await search('q=%25')).toEqual([]);
    expect(await search('q=zzz')).toEqual([]);
  });

  it('finds a pool by its address as a pool and a token by its address as a token', async () => {
    const pool = await search(`q=${POOL_ADDRESS}`);
    expect(pool.map((hit) => [Number(BigInt(hit.identity.poolKey.value)), hit.matched])).toEqual([[1, 'pool']]);
    const token = await search(`q=${TOKEN_ADDRESS}`);
    expect(token.map((hit) => [Number(BigInt(hit.identity.poolKey.value)), hit.matched])).toEqual([
      [1, 'token'],
      [2, 'token'],
    ]);
  });

  it('limits the hits, and a pool no hit can show takes none of them', async () => {
    expect(await search('limit=2')).toHaveLength(2);
    expect((await app.inject('/v1/search?limit=21')).statusCode).toBe(400);
  });

  it('marks a stale result once however many searches show it, and spends the address budget once', async () => {
    await redis.flushdb();
    await Promise.all([search(''), search(''), search('q=aaa')]);
    expect(await redis.exists(searchMarkKey('local', '1'))).toBe(1);
    expect(await redis.exists(searchMarkKey('local', '2'))).toBe(0);
    // A pool no hit can show (its token has no symbol) is neither marked nor charged to the budget.
    expect(await redis.exists(searchMarkKey('local', '4'))).toBe(0);
    const budgets = await redis.keys(searchBudgetKey('local', 'ip:*'));
    expect(budgets).toHaveLength(1);
    expect(await redis.get(budgets[0] as string)).toBe('1');
  });
});
