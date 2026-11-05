import type { LivePort } from '@invictus/data';
import { publishPoolDelta } from '@invictus/data';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createWarmUp } from '../../src/loops/warm-up/job.ts';
import type { Queues } from '../../src/queues.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

describe('warm-up', () => {
  let stack: Stack;
  let live: LivePort;
  beforeAll(async () => {
    stack = await openStack();
    live = {
      run: (script, keys, args) => stack.redis.eval(script, keys.length, ...keys, ...args),
      command: (words) => stack.redis.call(words[0] as string, ...(words.slice(1) as string[])),
    };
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
             (3, 102, now(), NULL, NULL, NULL, NULL, 438086664192)`.execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  const fieldsOf = (pool: string) => stack.redis.hgetall(`local:pool:${pool}`);
  const job = (batch = 2) =>
    createWarmUp({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { schedule: vi.fn() } as unknown as Queues,
      settings: () => ({ ...settingDefaults['worker.warm_up'], batch }),
      onReport: vi.fn(),
    });
  const run = (warm: ReturnType<typeof job>, tick: number) =>
    warm.handler({ tick }, { signal: new AbortController().signal, attempt: 1 });

  it('fills every pool key of a cache that lost them in one pass, and does nothing while the marker holds', async () => {
    const warm = job();
    await run(warm, 1);
    expect(await fieldsOf('1')).toMatchObject({
      sqrtPrice: '79228162514264337593543950336',
      tick: '0',
      liquidity: '5000',
      feePpb: '3000000',
    });
    expect(await fieldsOf('2')).toMatchObject({
      sqrtPrice: '158456325028528675187087900672',
      tick: '6931',
    });
    // A pool whose state holds no figure has no key: a missing figure is absent, not zero.
    expect(await stack.redis.exists('local:pool:3')).toBe(0);
    expect(await stack.redis.get('local:warm:marker')).toBe('ready');

    await stack.redis.del('local:pool:1');
    await run(warm, 2);
    expect(await stack.redis.exists('local:pool:1')).toBe(0);

    // The cache is flushed: marker and keys go together, and the next tick refills.
    await stack.redis.flushdb();
    await run(warm, 3);
    expect(await fieldsOf('1')).toMatchObject({ tick: '0' });
    expect(await stack.redis.get('local:warm:marker')).toBe('ready');
  });

  it('never replaces a key a newer live write holds', async () => {
    await stack.redis.flushdb();
    await publishPoolDelta(live, 'local', '1', { writer: 'event', rev: '999999999999999', fields: { tick: '77' } });
    await run(job(), 4);
    expect(await fieldsOf('1')).toMatchObject({ tick: '77' });
  });

  it('leaves a refill in progress to the process that started it, and takes it up again once it expires', async () => {
    await stack.redis.flushdb();
    await stack.redis.set('local:warm:marker', 'refilling:9', 'PX', 60_000);
    await run(job(), 5);
    expect(await stack.redis.exists('local:pool:1')).toBe(0);
    await stack.redis.del('local:warm:marker');
    await run(job(), 6);
    expect(await stack.redis.exists('local:pool:1')).toBe(1);
  });
});
