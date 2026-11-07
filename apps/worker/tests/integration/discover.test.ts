import { discoverKey } from '@invictus/contracts/internal';
import { heartbeat, type LivePort } from '@invictus/data';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDiscover } from '../../src/loops/discover/job.ts';
import type { Queues } from '../../src/queues.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

// A chain no other test uses: the test files share one Redis, and attention lists are keyed by env and chain alone.
const CHAIN = 'eip155:42161';
const NOW = 2_000_000;

describe('discover', () => {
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
        VALUES (1, 'eip155:42161', 'chain-one', 'evm', 'Chain One', 1, 1, 1000);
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
      FROM (VALUES ('a1'), ('b2'), ('c3'), ('d4')) AS v(ref);
      INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, has_hook,
        liquidity, as_of, tvl_usd, price_usd, pool_created_at)
      VALUES (1, 1, 1, 1, 1, 2, false, 'active', now(), 500, 2, '2027-01-01'),
             (2, 1, 1, 1, 1, 2, false, 'active', now(), 9000, 1, '2027-01-03'),
             (3, 1, 1, 1, 1, 2, false, 'active', now(), 70, NULL, '2027-01-02'),
             (4, 1, 1, 1, 1, 2, false, 'active', now(), 99999, 3, '2027-01-04');
      INSERT INTO market.pool_windows (pool_id, timeframe, chain_no, block_number, as_of, volume_usd)
      VALUES (1, '1d', 1, 1, now(), 10), (2, '1d', 1, 1, now(), 1000)`.execute(stack.owner);
    // Pools 1 to 3 are attended; pool 4 is not, so it is on no list.
    await heartbeat(live, 'local', 'hot', CHAIN, '1', NOW + 60_000);
    await heartbeat(live, 'local', 'warm', CHAIN, '2', NOW + 60_000);
    await heartbeat(live, 'local', 'warm', CHAIN, '3', NOW + 60_000);
    await heartbeat(live, 'local', 'warm', CHAIN, '4', NOW - 1);
  }, 120_000);
  afterAll(() => stack.close());

  const list = async (sort: string) =>
    JSON.parse((await stack.redis.get(discoverKey('local', CHAIN, 'all', sort))) ?? 'null');

  it('writes the first k of each sort over the warm pools, leaves out a pool without the figure, and stamps the pass', async () => {
    const onReport = vi.fn();
    const job = createDiscover({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { schedule: vi.fn() } as unknown as Queues,
      chains: [CHAIN],
      settings: () => ({ tick_ms: 15_000, k: 2, batch: 2 }),
      now: () => NOW,
      onReport,
    });
    await job.handler({ chain: CHAIN, tick: 0 }, { signal: new AbortController().signal, attempt: 1 });
    expect((await list('tvl')).poolIds).toEqual(['2', '1']);
    expect((await list('tvl')).stamp).toBe(2000);
    expect((await list('price')).poolIds).toEqual(['1', '2']);
    expect((await list('age')).poolIds).toEqual(['2', '3']);
    expect((await list('volume')).poolIds).toEqual(['2', '1']);
    expect((await list('fees')).poolIds).toEqual([]);
    expect(onReport).toHaveBeenCalledWith(CHAIN, { pools: 3, written: 8 });
    expect(await stack.redis.pttl(discoverKey('local', CHAIN, 'all', 'tvl'))).toBeGreaterThan(0);
  });
  it('run twice writes the same lists and stamps, reports the same counts and sets the expiry again', async () => {
    const onReport = vi.fn();
    const job = createDiscover({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { schedule: vi.fn() } as unknown as Queues,
      chains: [CHAIN],
      settings: () => ({ tick_ms: 15_000, k: 2, batch: 2 }),
      now: () => NOW,
      onReport,
    });
    const sorts = ['tvl', 'price', 'age', 'volume', 'fees'];
    const held = async () => Promise.all(sorts.map((sort) => list(sort)));
    await job.handler({ chain: CHAIN, tick: 0 }, { signal: new AbortController().signal, attempt: 1 });
    const first = await held();
    await stack.redis.pexpire(discoverKey('local', CHAIN, 'all', 'tvl'), 1_000);
    await job.handler({ chain: CHAIN, tick: 1 }, { signal: new AbortController().signal, attempt: 1 });
    expect(await held()).toEqual(first);
    expect(onReport.mock.calls[1]).toEqual(onReport.mock.calls[0]);
    // The expiry is four passes again, not what the first run left.
    const ttl = await stack.redis.pttl(discoverKey('local', CHAIN, 'all', 'tvl'));
    expect(ttl).toBeGreaterThan(1_000);
    expect(ttl).toBeLessThanOrEqual(4 * 15_000);
  });
});
