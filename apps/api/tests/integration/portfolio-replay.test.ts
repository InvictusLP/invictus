import { positionReplaySchema } from '@invictus/contracts';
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

const get = (session: Opened, id: string) =>
  app.inject({
    method: 'GET',
    url: `/v1/me/positions/${encodeURIComponent(id)}/replay`,
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });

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

const ID = 'base:uniswap:v3:base:0x0000000000000000000000000000000000000001:42';
const T0 = 1_790_000_000;
const candles = [0, 1, 2, 3].map((i) => ({
  at: T0 + i * 3600,
  open: '1',
  high: '2',
  low: '0.5',
  close: String(1 + i),
}));

/** A closed holding with the replay stored at its close, and the ledger rows of its add and claim. */
const seed = async (session: Opened, address: string, replay = true) => {
  const wallet = (
    await owner.query<{ id: string }>(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'embedded', 'created') RETURNING id",
      [session.principal, address],
    )
  ).rows[0]?.id;
  const holding = (
    await owner.query<{ id: string }>(
      `INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, closed_at)
       VALUES ($1, $2, 1, 'closed', to_timestamp($3), to_timestamp($4)) RETURNING id`,
      [session.principal, wallet, T0 + 3600, T0 + 3 * 3600],
    )
  ).rows[0]?.id;
  if (replay)
    await owner.query(
      `INSERT INTO portfolio.replays (holding_id, principal_id, prices, lead, candles, pnl_usd, range_low, range_high, as_of)
       VALUES ($1, $2, '{1,2,3,4}', 1, $3, '{NULL,5,NULL,12}', 0.5, 3, to_timestamp($4))`,
      [holding, session.principal, JSON.stringify({ candles }), T0 + 4 * 3600],
    );
  for (const [kind, at, usd] of [
    ['add', T0 + 3600 + 60, '100'],
    ['claim', T0 + 2 * 3600 + 5, '-7'],
    ['add', T0 - 10, '1'],
  ] as const)
    await owner.query(
      `INSERT INTO portfolio.ledger (principal_id, holding_id, kind, token_id, amount, value_usd, value_state, chain_no, occurred_at)
       VALUES ($1, $2, $3, 1, 1, $4, 'exact', 1, to_timestamp($5))`,
      [session.principal, holding, kind, usd, at],
    );
};

describe('getPositionReplay', () => {
  it('answers a closed position from its stored replay, its adds and claims on the candle that holds them', async () => {
    const a = await openSession(reader, redis, 'did:privy:replay');
    await seed(a, 'a1'.repeat(20));
    const res = await get(a, ID);
    expect(res.statusCode, res.body).toBe(200);
    const replay = positionReplaySchema.parse(res.json());
    expect(replay).toMatchObject({
      id: ID,
      prices: ['1', '2', '3', '4'],
      lead: 1,
      rangeLow: '0.5',
      rangeHigh: '3',
      asOf: T0 + 4 * 3600,
    });
    expect(replay.candles).toEqual(candles);
    expect(replay.pnlUsd[0]).toBeNull();
    expect(replay.pnlUsd[1]).toMatchObject({ status: 'exact', value: '5' });
    expect(replay.pnlUsd[2]).toMatchObject({ status: 'unavailable' });
    // The add before the first candle has no candle; the others sit on the candle that began at or before them.
    expect(replay.events).toEqual([
      { candle: 1, kind: 'add', usd: '100' },
      { candle: 2, kind: 'claim', usd: '7' },
    ]);
  });

  it('is 404 for a position with no stored replay, another account’s, an unknown or a malformed id', async () => {
    const a = await openSession(reader, redis, 'did:privy:replay-none');
    const b = await openSession(reader, redis, 'did:privy:replay-other');
    await seed(a, 'b2'.repeat(20), false);
    expect((await get(a, ID)).statusCode).toBe(404);
    const c = await openSession(reader, redis, 'did:privy:replay-owner');
    await seed(c, 'c3'.repeat(20));
    expect((await get(b, ID)).statusCode).toBe(404);
    expect((await get(c, ID)).statusCode).toBe(200);
    for (const id of ['x', 'base:uniswap:v3:base:0x01:42', ID.replace(':42', ':43'), ID.replace('base:', 'nowhere:')])
      expect((await get(c, id)).statusCode).toBe(404);
  });
});
