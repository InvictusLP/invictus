import { poolPageSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished, vi } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const POOLS = 12;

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
  // Twelve pools on one pair. Liquidity repeats (ties) and the last pool has none stored; volume exists for all but
  // the last two, so both orders have missing figures to place last.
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
        token1_id, fee_kind, fee_ppb, tick_spacing)
      SELECT 1, 1, 'tick', 'contract', 1, decode(lpad(to_hex(i), 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60
      FROM generate_series(1, ${POOLS}) i;
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, price_usd, tvl_usd, liquidity, gaps, as_of)
      SELECT pool_id, 1, 1, 1, 1, 2, 500000, 60, false, 1.5,
             CASE WHEN pool_id = ${POOLS} THEN NULL ELSE (pool_id % 3) * 100 END, 'active',
             CASE WHEN pool_id = ${POOLS} THEN '{"tvl_usd": "no liquidity data"}'::jsonb ELSE '{}' END, now()
      FROM market.pools;
    INSERT INTO market.pool_windows (pool_id, timeframe, chain_no, volume_usd, volume_prev_usd, block_number, as_of)
      SELECT pool_id, '1d', 1, pool_id * 10, pool_id * 5, 1, now() FROM market.pools WHERE pool_id <= ${POOLS - 2};
    INSERT INTO market.directory_counts (chain_no, tab, total, facets, as_of) VALUES
      (1, 'all', ${POOLS}, '{"protocols": {"uniswap": ${POOLS}}, "variants": {"v3": ${POOLS}}, "launchpads": {}, "tags": {}, "hooked": 0}', now());
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

type Page = { items: { identity: { poolKey: { value: string } } }[]; nextCursor: string | null; total: number | null };
const get = async (url: string): Promise<Page> => (await app.inject(url)).json();
const ids = (page: Page) => page.items.map((item) => item.identity.poolKey.value);

async function walk(query: string, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page = await get(`/v1/pools?${query}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    seen.push(...ids(page));
    cursor = page.nextCursor;
  } while (cursor);
  return seen;
}

describe('listPools', () => {
  it.each([
    'sort=tvl&direction=desc',
    'sort=tvl&direction=asc',
    'sort=volume&direction=desc',
    'sort=volume&direction=asc',
    'sort=age&direction=desc',
  ])('keyset pages equal the one page of every row (%s)', async (query) => {
    const whole = ids(await get(`/v1/pools?${query}&limit=100`));
    expect(whole).toHaveLength(POOLS);
    expect(new Set(whole).size).toBe(POOLS);
    expect(await walk(query, 5)).toEqual(whole);
    expect(await walk(query, 1)).toEqual(whole);
  });

  it('answers a page in the registry schema', async () => {
    const res = await app.inject('/v1/pools?limit=100');
    expect(res.statusCode).toBe(200);
    expect(poolPageSchema.safeParse(res.json()).success).toBe(true);
  });

  it('answers a missing figure unavailable with its reason, never zero', async () => {
    const page = (await get('/v1/pools?sort=tvl&limit=100')) as unknown as {
      items: { tvlUsd: unknown; volumeUsd: unknown; marketCapUsd: unknown }[];
    };
    expect(page.items.at(-1)).toMatchObject({
      tvlUsd: { status: 'unavailable', reason: 'no liquidity data' },
      volumeUsd: { status: 'unavailable' },
      marketCapUsd: { status: 'unavailable', reason: 'circulating supply is not reviewed yet' },
    });
    expect(page.items[0]).toMatchObject({ tvlUsd: { status: 'exact', value: '200' } });
  });

  it('narrows by a range and gives the stored total only for an unfiltered list', async () => {
    expect((await get('/v1/pools?chain=eip155:8453&limit=100')).total).toBe(POOLS);
    // No count is stored for all chains, so none is given.
    expect((await get('/v1/pools?limit=100')).total).toBeNull();
    const narrowed = await get('/v1/pools?chain=eip155:8453&minTvlUsd=200&limit=100');
    expect(ids(narrowed)).toHaveLength(4);
    expect(narrowed.total).toBeNull();
  });

  it('refuses a cursor it did not hand out, whatever the way it is wrong', async () => {
    const wire = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const first = await get('/v1/pools?sort=age&limit=1');
    const cursors = [
      'not-a-cursor',
      wire(['tvl', 'abc', '1']),
      wire(['tvl', '1', '9223372036854775808']),
      wire(['age', '2026-13-45 00:00:00+00', '1']),
      first.nextCursor,
    ];
    for (const cursor of cursors) {
      const sort = cursor === first.nextCursor ? 'tvl' : cursor === cursors[3] ? 'age' : 'tvl';
      expect((await app.inject(`/v1/pools?sort=${sort}&cursor=${cursor}`)).statusCode, String(cursor)).toBe(400);
    }
  });

  it('shows and sorts a market cap only once the supply was reviewed', async () => {
    await owner.query(`UPDATE market.pool_cards SET market_cap_usd = pool_id * 10`);
    await owner.query(`UPDATE market.pool_cards SET sources = '{"exclusions": "v1"}' WHERE pool_id <= 3`);
    const body = (await get('/v1/pools?sort=marketCap&limit=100')) as unknown as {
      items: { identity: { poolKey: { value: string } }; marketCapUsd: { status: string } }[];
    };
    // Reviewed pools 3, 2, 1 lead by cap; the unreviewed ones have no cap to sort by and follow.
    expect(body.items.slice(0, 3).map((item) => item.identity.poolKey.value.slice(-2))).toEqual(['03', '02', '01']);
    expect(body.items.filter((item) => item.marketCapUsd.status === 'exact')).toHaveLength(3);
    const bounded = await get('/v1/pools?minMarketCapUsd=1&limit=100');
    expect(ids(bounded)).toHaveLength(3);
  });

  it('serves a kept page with no query, and a 304 for its ETag', async () => {
    const url = '/v1/pools?sort=volume&limit=25';
    // The page is versioned by a TTL epoch: a frozen clock keeps every request inside one epoch.
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    const cold = performance.now();
    const first = await app.inject(url);
    const coldMs = performance.now() - cold;
    const spy = vi.spyOn(reader, 'query');
    const warm = performance.now();
    await Promise.all(Array.from({ length: 100 }, () => app.inject(url)));
    const warmMs = (performance.now() - warm) / 100;
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    // The probe: what a miss costs against a hit on a real page (see the pull request).
    console.info(`listPools page: miss ${coldMs.toFixed(2)} ms, hit ${warmMs.toFixed(3)} ms each of 100 concurrent`);
    const res = await app.inject({ url, headers: { 'if-none-match': String(first.headers.etag) } });
    expect(res.statusCode).toBe(304);
  });
});

describe('getPoolFacets', () => {
  it('answers the stored counts', async () => {
    const body = (await app.inject('/v1/pools/facets?chain=eip155:8453')).json();
    expect(body).toMatchObject({
      protocols: [{ id: 'uniswap', count: POOLS }],
      variants: [{ id: 'v3', count: POOLS }],
      hooked: 0,
      total: POOLS,
    });
  });

  it('is 503 where no counts are stored, never an empty facet set', async () => {
    expect((await app.inject('/v1/pools/facets')).statusCode).toBe(503);
  });
});
