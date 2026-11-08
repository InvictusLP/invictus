import { poolDetailSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { base58 } from '@invictus/protocols';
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

const POOL = base58(new Uint8Array(32).fill(7));
const WSOL = new Uint8Array(32).fill(1);
const USDC = new Uint8Array(32).fill(2);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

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
  // A Raydium CLMM pool of a 9-decimal and a 6-decimal token, with the Q96 square-root price the indexer stores for the
  // recorded mainnet SOL-USDC pool (tick -24220).
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (2, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'solana', 'svm', 'Solana', 1, 1, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('raydium', 'Raydium');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'clmm', 'svm', 'tick', 'account', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
      VALUES (2, 'svm', 1, 'raydium-clmm', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier) VALUES
      (2, 'svm', 'spl', decode('${hex(WSOL)}', 'hex'), 9, 'SOL', 'Wrapped SOL', 'trusted'),
      (2, 'svm', 'spl', decode('${hex(USDC)}', 'hex'), 6, 'USDC', 'USD Coin', 'trusted');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (2, 1, 2, 2, 'anchor_tier', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (2, 1, 'tick', 'account', 1, decode('${hex(new Uint8Array(32).fill(7))}', 'hex'), 1, 1, 2, 'fixed', 500000, 1);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, gaps, as_of, tvl_usd)
      VALUES (1, 2, 1, 1, 1, 2, 500000, 1, false, 'active', '{}', now(), 100);
    INSERT INTO market.pool_state (pool_id, block_number, block_time, sqrt_price, tick, liquidity)
      VALUES (1, 466547986, now(), 23603756408603179042515976192, -24220, 81535188521198);
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('getPool on the solana slug', () => {
  it('answers a pool named by its base58 account, with the price its Q96 square root gives', async () => {
    const res = await app.inject(`/v1/pools/solana/raydium/clmm/raydium-clmm/${POOL}`);
    expect(res.statusCode).toBe(200);
    const detail = poolDetailSchema.parse(res.json());
    expect(detail.pool.identity.poolKey.value).toBe(POOL);
    expect(detail.pool.identity.chain).toBe('solana');
    expect(detail.poolPrice).toMatchObject({ status: 'exact' });
    // Tick -24220 at 9 and 6 decimals: about 88.8 USDC per SOL.
    const price = Number((detail.poolPrice as { value: string }).value);
    expect(price).toBeGreaterThan(80);
    expect(price).toBeLessThan(100);
  });

  it('answers 404 for a base58 key that is not a 32-byte account, and for an unregistered one', async () => {
    expect((await app.inject('/v1/pools/solana/raydium/clmm/raydium-clmm/abc')).statusCode).toBe(404);
    const other = base58(new Uint8Array(32).fill(9));
    expect((await app.inject(`/v1/pools/solana/raydium/clmm/raydium-clmm/${other}`)).statusCode).toBe(404);
  });
});
