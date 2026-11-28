import { type LivePort, livePort, publishPoolDelta } from '@invictus/data';
import { Redis } from 'ioredis';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createWarmUp } from '../../src/loops/warm-up/job.ts';
import type { Queues } from '../../src/queues.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

describe('warm-up', () => {
  let stack: Stack;
  // A Redis database of this suite's own: it flushes it, and no other suite lives there.
  let cache: Redis;
  let live: LivePort;
  beforeAll(async () => {
    stack = await openStack();
    cache = new Redis(inject('redisUrl'), { db: 9 });
    live = livePort(cache);
    await sql`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        VALUES (1, 'eip155:1', 'chain-one', 'evm', 'Chain One', 1, 1, 1000);
      INSERT INTO dex.protocols (slug, name) VALUES ('test', 'Test');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'test', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'first', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address)
        VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'));
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing, created_block)
      SELECT 1, 1, 'tick', 'contract', 1, decode(repeat(ref, 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60, 10
      FROM (VALUES ('a1'), ('b2'), ('c3')) AS v(ref);
      INSERT INTO market.pool_state (pool_id, block_number, block_time, sqrt_price, tick, liquidity, fee_ppb, revision)
      VALUES (1, 100, now(), 79228162514264337593543950336, 0, 5000, 3000000, 429496729600),
             (2, 101, now(), 158456325028528675187087900672, 6931, NULL, NULL, 433791696896),
             (3, 102, now(), NULL, NULL, NULL, NULL, 438086664192);
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'bin', 'evm', 'bin', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 2, 'bin', 'test');
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, bin_step, created_block)
        VALUES (1, 2, 'bin', 'contract', 2, decode(repeat('d4', 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 25, 10);
      INSERT INTO market.pool_state (pool_id, block_number, block_time, active_bin_id, revision)
        VALUES (4, 102, now(), 0, 438086664192)`.execute(stack.owner);
  }, 120_000);
  afterAll(async () => {
    await cache.flushdb();
    cache.disconnect();
    await stack.close();
  });

  const fieldsOf = (pool: string) => cache.hgetall(`local:pool:${pool}`);
  const job = (settings: Partial<{ batch: number; max_pools: number }> = {}, port: LivePort = live) =>
    createWarmUp({
      db: stack.as('worker'),
      live: port,
      env: 'local',
      queues: { schedule: vi.fn() } as unknown as Queues,
      settings: () => ({ ...settingDefaults['worker.warm_up'], batch: 2, ...settings }),
      onReport: vi.fn(),
    });
  const run = (warm: ReturnType<typeof job>, tick = 0) =>
    warm.handler({ tick }, { signal: new AbortController().signal, attempt: 1 });
  const marker = () => cache.get('local:warm:marker');

  it('fills every pool key of a cache that lost them in one pass, and does nothing while the marker holds', async () => {
    await cache.flushdb();
    const warm = job();
    await run(warm);
    expect(await fieldsOf('1')).toMatchObject({
      sqrtPrice: '79228162514264337593543950336',
      tick: '0',
      liquidity: '5000',
      feePpb: '3000000',
    });
    expect(await fieldsOf('2')).toMatchObject({ sqrtPrice: '158456325028528675187087900672', tick: '6931' });
    expect(await fieldsOf('4')).toMatchObject({ activeBinId: '0' });
    expect(await fieldsOf('1')).not.toHaveProperty('activeBinId');
    expect(await fieldsOf('2')).not.toHaveProperty('activeBinId');
    // A pool whose state holds no figure has no key: a missing figure is absent, not zero.
    expect(await cache.exists('local:pool:3')).toBe(0);
    expect(await marker()).toBe('ready');

    await cache.del('local:pool:1');
    await run(warm);
    expect(await cache.exists('local:pool:1')).toBe(0);

    // The cache is flushed: marker and keys go together, and the next tick refills.
    await cache.flushdb();
    await run(warm);
    expect(await fieldsOf('1')).toMatchObject({ tick: '0' });
    expect(await marker()).toBe('ready');
  });

  it('never replaces a key a newer live write holds', async () => {
    await cache.flushdb();
    await publishPoolDelta(live, 'local', '1', { writer: 'event', rev: '999999999999999', fields: { tick: '77' } });
    await run(job());
    expect(await fieldsOf('1')).toMatchObject({ tick: '77' });
  });

  it('does not call the refill done while pools are left past max_pools, and finishes it from its cursor on the next tick', async () => {
    await cache.flushdb();
    const warm = job({ max_pools: 2 });
    await run(warm);
    expect(await cache.exists('local:pool:1', 'local:pool:2')).toBe(2);
    expect(await marker()).toMatch(/^refilling:[0-9a-f-]+:2$/);
    expect(await cache.exists('local:pool:3')).toBe(0);
    await cache.del('local:pool:1');
    await run(warm);
    // The second tick reads pools 3 and 4; the next confirms the end of the list. Pool 1 is not rewritten.
    expect(await marker()).toMatch(/^refilling:[0-9a-f-]+:4$/);
    await run(warm);
    expect(await marker()).toBe('ready');
    expect(await cache.exists('local:pool:1')).toBe(0);
  });

  it('takes over a refill another process left at its cursor, and leaves a marker it does not understand alone', async () => {
    await cache.flushdb();
    await cache.set('local:warm:marker', 'refilling:11111111-1111-4111-8111-111111111111:1', 'PX', 60_000);
    await run(job());
    expect(await cache.exists('local:pool:1')).toBe(0);
    expect(await cache.exists('local:pool:2')).toBe(1);
    expect(await marker()).toBe('ready');

    await cache.flushdb();
    await cache.set('local:warm:marker', 'refilling:9', 'PX', 60_000);
    await run(job());
    expect(await cache.exists('local:pool:1')).toBe(0);
    expect(await marker()).toBe('refilling:9');
    await cache.del('local:warm:marker');
    await run(job());
    expect(await cache.exists('local:pool:1')).toBe(1);
  });

  it('stops without marking ready when the cache is flushed in the middle, and refills fully on the next tick', async () => {
    await cache.flushdb();
    let flushed = false;
    // Flush the cache right after the first move of the marker, as a restart of Redis would.
    const flushing: LivePort = {
      ...live,
      run: async (script, keys, args) => {
        const result = await live.run(script, keys, args);
        if (!flushed && script.includes("redis.call('GET'") && String(args[1]).startsWith('refilling:')) {
          flushed = true;
          await cache.flushdb();
        }
        return result;
      },
    };
    await run(job({ batch: 1 }, flushing));
    expect(flushed).toBe(true);
    expect(await marker()).toBeNull();
    await run(job());
    expect(await marker()).toBe('ready');
    expect(await fieldsOf('1')).toMatchObject({ tick: '0' });
    expect(await fieldsOf('2')).toMatchObject({ tick: '6931' });
  });
});
