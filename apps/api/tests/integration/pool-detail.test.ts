import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { poolDetailSchema } from '@invictus/schemas';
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
const poolOf = async (pool: number) => app.inject(`/v1/pools/base/uniswap/v3/base/${address(pool)}`);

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
  // Tokens 1 and 2 have 18 decimals, so the price at tick 0 is 1. Pool 1 (base token 1, quote token 2) has state,
  // a sibling (pool 3, the same base token), a minute of candle coverage and the `deposit` action on; pool 2 has no
  // state and no coverage. The action flags are the deployment's.
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A', 'trusted'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'Token B', 'unknown'),
      (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 18, 'CCC', 'Token C', 'unknown');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'anchor_tier', 'high', 1), (1, 1, 3, 3, 'address_order', 'low', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing) VALUES
      (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60),
      (1, 1, 'tick', 'contract', 1, decode(lpad('2', 40, '0'), 'hex'), 2, 1, 3, 'fixed', 500000, 60),
      (1, 1, 'tick', 'contract', 1, decode(lpad('3', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, gaps, as_of, tvl_usd) VALUES
      (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', '{}', now(), 100),
      (2, 1, 1, 1, 1, 3, 500000, 60, false, 'none', '{}', now(), 50),
      (3, 1, 1, 1, 1, 2, 500000, 60, false, 'active', '{}', now(), 900);
    INSERT INTO market.pool_state (pool_id, block_number, block_time, reserve0, reserve1, sqrt_price, tick, liquidity)
      VALUES (1, 1, now(), 5000, 7000, 79228162514264337593543950336, 0, 1000);
    INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      VALUES (1, '1m', now() - interval '1 day', now(), 'swap', 'indexer'),
             (1, '1h', now() - interval '1 day', now(), 'swap', 'indexer');
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at, total_supply, supply_source)
      VALUES (2, 2, 'exact', now(), NULL, NULL), (1, 5, 'exact', now(), 1000000, 'erc20_total_supply');
    INSERT INTO asset.supply_snapshots (token_id, observed_at, valid_until, block_number, total_supply, method)
      VALUES (1, now() - interval '2 days', now() - interval '1 day', 1, 900000, 'erc20_total_supply'),
             (1, now(), now() + interval '12 hours', 2, 1000000, 'erc20_total_supply');
    INSERT INTO asset.risks (token_id, source, verdict, findings, checked_at)
      VALUES (1, 'goplus', 'ok', '{"checks":[{"check":"honeypot","risk":"none"}]}', now());
    INSERT INTO market.pool_risks (pool_id, source, locked_liquidity_pct, checked_at) VALUES (1, 'goplus', 80, now());
    INSERT INTO console.maintainers (id, name, login) VALUES ('00000000-0000-7000-8000-000000000001', 'm', 'm@x');
    INSERT INTO execution.action_flags (deployment_id, action, enabled, cycle_ref, set_by) VALUES
      (1, 'deposit', true, 'cycle-1', '00000000-0000-7000-8000-000000000001'),
      (1, 'swap', false, 'cycle-2', '00000000-0000-7000-8000-000000000001');
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('getPool', () => {
  it('answers the pool from its stored rows, each figure with the state it was read in', async () => {
    const res = await poolOf(1);
    expect(res.statusCode).toBe(200);
    const detail = poolDetailSchema.parse(res.json());
    expect(detail.pool.identity.poolKey.value).toBe(address(1));
    expect(detail.poolPrice).toMatchObject({ status: 'exact', value: '1.000000000000000000' });
    expect(detail.quotePriceUsd).toMatchObject({ status: 'exact', value: '2' });
    // Token 1 is token0 and the base: reserves are in pool order.
    expect(detail.reserves).toMatchObject({
      base: { status: 'exact', value: '5000' },
      quote: { status: 'exact', value: '7000' },
    });
    expect(detail.supply.total).toMatchObject({ status: 'exact', value: '1000000' });
    // No reviewed exclusions: the circulating supply is not guessed.
    expect(detail.supply.circulating).toEqual({
      status: 'unavailable',
      reason: 'circulating supply is not reviewed yet',
    });
    expect(detail.liquidity).toBe('active');
    expect(detail.orientation.reason).toBe('anchor tier, high confidence');
    expect(detail.trust).toEqual({ base: 'trusted', quote: 'unknown' });
    expect(detail.security).toMatchObject({ status: 'exact' });
    expect((detail.security as { value: { checks: unknown; lockedLiquidityPercent: unknown } }).value).toMatchObject({
      checks: [{ check: 'honeypot', risk: 'none', source: 'goplus' }],
      lockedLiquidityPercent: { source: 'goplus', value: '80' },
    });
  });

  it('reads the supply as fresh for as long as its own sample holds, however old the price is', async () => {
    const now = Date.now;
    let clockOffset = 60_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + clockOffset);
    // The time it was sampled, and how long it holds from now.
    const sample = async (age: string, holds: string) => {
      await owner.query('DELETE FROM asset.supply_snapshots WHERE token_id = 1');
      const { rows } = await owner.query(
        `INSERT INTO asset.supply_snapshots (token_id, observed_at, valid_until, block_number, total_supply, method)
         VALUES (1, now() - $1::interval, now() + $2::interval, 2, 1000000, 'erc20_total_supply')
         RETURNING extract(epoch FROM observed_at)::int AS at`,
        [age, holds],
      );
      return rows[0].at;
    };
    const total = async () => {
      clockOffset += 10_000;
      return poolDetailSchema.parse((await poolOf(1)).json()).supply.total;
    };
    try {
      let observedAt = await sample('6 hours', '6 hours');
      expect(await total()).toEqual({ status: 'exact', value: '1000000', observedAt });
      observedAt = await sample('5 minutes', '-1 minute');
      expect(await total()).toEqual({ status: 'stale', value: '1000000', observedAt });
      await owner.query('UPDATE asset.supply_snapshots SET valid_until = NULL WHERE token_id = 1');
      expect(await total()).toEqual({ status: 'stale', value: '1000000', observedAt });
      await owner.query('DELETE FROM asset.supply_snapshots WHERE token_id = 1');
      expect(await total()).toMatchObject({ status: 'unavailable' });
    } finally {
      clock.mockRestore();
      await sample('0 seconds', '12 hours');
    }
  });

  it('dates retained lock figures by the observation and hides legacy failures with no known time', async () => {
    const now = Date.now;
    let clockOffset = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + clockOffset);
    try {
      clockOffset += 10_000; // Advance the public response cache version after each database mutation.
      await owner.query(`UPDATE market.pool_risks SET observed_at = now() - interval '30 days',
        checked_at = now(), findings = '{"transient":true}' WHERE pool_id = 1`);
      const stale = poolDetailSchema.parse((await poolOf(1)).json()).security;
      expect(stale).toMatchObject({
        status: 'stale',
        value: { lockedLiquidityPercent: { source: 'goplus', value: '80' } },
      });
      await owner.query('UPDATE market.pool_risks SET observed_at = NULL WHERE pool_id = 1');
      clockOffset += 10_000;
      const legacy = poolDetailSchema.parse((await poolOf(1)).json()).security;
      expect(legacy).toMatchObject({ status: 'exact', value: { lockedLiquidityPercent: null } });
    } finally {
      clock.mockRestore();
      await owner.query(`UPDATE market.pool_risks SET observed_at = NULL, checked_at = now(), findings = '{}'
        WHERE pool_id = 1`);
    }
  });

  it('lists the sibling pools of the base token and the intervals its coverage offers', async () => {
    const detail = poolDetailSchema.parse((await poolOf(1)).json());
    expect(detail.siblings.map((sibling) => sibling.identity.poolKey.value)).toEqual([address(3), address(2)]);
    // Minutes and hours are stored; 5m is not; 4h folds the hours; seconds come from the minute coverage on a tick pool.
    expect(detail.intervals).toEqual(['1s', '5s', '15s', '30s', '1m', '1h', '4h']);
  });

  it('offers only the actions whose flag is on, and says why another is not', async () => {
    const { actions } = poolDetailSchema.parse((await poolOf(1)).json());
    expect(actions.deposit).toEqual({ enabled: true });
    expect(actions.swap).toEqual({ enabled: false, reason: 'turned off for this deployment' });
    expect(actions.add).toEqual({ enabled: false, reason: 'not turned on for this deployment yet' });
  });

  it('answers a pool with no state or coverage with unavailable figures, never zeros', async () => {
    const detail = poolDetailSchema.parse((await poolOf(2)).json());
    expect(detail.poolPrice.status).toBe('unavailable');
    expect(detail.reserves.base.status).toBe('unavailable');
    expect(detail.liquidity).toBe('none');
    expect(detail.security).toMatchObject({ status: 'exact' });
    // Nothing is covered yet: every interval is offered, each answering gaps.
    expect(detail.intervals.length).toBeGreaterThan(7);
    // The flags are the deployment's, so this pool has the same gates as pool 1.
    expect(detail.actions.deposit).toEqual({ enabled: true });
  });

  it('is a 404 for a pool no table holds, and a crawl writes no outbox row', async () => {
    expect((await poolOf(9)).statusCode).toBe(404);
    for (const pool of [1, 2, 3]) await poolOf(pool);
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM system.outbox');
    expect(rows[0].n).toBe(0);
  });
});
