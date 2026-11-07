import { JOBS } from '@invictus/contracts/internal';
import type { LivePort } from '@invictus/data';
import { heartbeat } from '@invictus/data';
import { readEnabledChains } from '@invictus/db';
import { Queue } from 'bullmq';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAttentionTrim } from '../../src/loops/attention-trim/job.ts';
import type { Queues } from '../../src/queues.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const CHAIN = 'eip155:1';
const NOW = 1_000_000;

describe('attention trim', () => {
  let stack: Stack;
  let live: LivePort;
  let pools: string[];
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
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (1, 'evm', 1, 'first', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address)
        VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'));
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1)`.execute(stack.owner);
    const { rows } = await sql<{ pool_id: string }>`
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing, created_block)
      SELECT 1, 1, 'tick', 'contract', 1, decode(repeat(ref, 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60, 10
      FROM (VALUES ('a1'), ('b2'), ('c3')) AS v(ref)
      ORDER BY ref RETURNING pool_id::text AS pool_id`.execute(stack.owner);
    pools = rows.map((row) => row.pool_id);
    // The last pool has coverage already: its history is not asked for again.
    await sql`
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      VALUES (${pools[2]}, '1h', '2027-01-01', '2027-01-02', 'provider', 'provider'),
             -- The indexer's own coverage of a pool is not its history.
             (${pools[0]}, '1m', '2027-01-01', '2027-01-02', 'swap', 'indexer')`.execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('drops expired members, and asks once for the history of each attended pool without coverage', async () => {
    const [live1, live2, covered] = pools as [string, string, string];
    await heartbeat(live, 'local', 'hot', CHAIN, live1, NOW + 60_000);
    await heartbeat(live, 'local', 'warm', CHAIN, live2, NOW + 60_000);
    await heartbeat(live, 'local', 'cooling', CHAIN, covered, NOW + 60_000);
    await heartbeat(live, 'local', 'hot', CHAIN, '999999', NOW - 1);
    const queues = stack.queues();
    const onReport = vi.fn();
    const job = createAttentionTrim({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues,
      chains: async () => [CHAIN],
      settings: () => ({ tick_ms: 60_000, batch: 1 }),
      now: () => NOW,
      onReport,
    });
    const run = () => job.handler({ chain: CHAIN, tick: 0 }, { signal: new AbortController().signal, attempt: 1 });
    await run();
    // Run again: the expired member is already gone, and the retained job of each pool is not queued a second time.
    await run();

    expect(await stack.redis.zrange(`local:att:hot:${CHAIN}`, '0', '-1')).toEqual([live1]);
    const history = new Queue(JOBS['pool-history'].queue, { connection: stack.redis, prefix: stack.prefix });
    const jobs = await history.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed']);
    await history.close();
    expect(jobs.map((item) => item.data.pool.poolKey.value).sort()).toEqual([
      `0x${'a1'.repeat(20)}`,
      `0x${'b2'.repeat(20)}`,
    ]);
    expect(onReport).toHaveBeenCalledTimes(2);
    expect(onReport).toHaveBeenLastCalledWith(CHAIN, { attended: 3, enqueued: 2 });
  });

  it('adds the jobs of a page in one call to the queue, not one per pool', async () => {
    const real = stack.queues();
    const enqueueMany = vi.fn(real.enqueueMany);
    const job = createAttentionTrim({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { ...real, enqueueMany },
      chains: async () => [CHAIN],
      settings: () => ({ tick_ms: 60_000, batch: 10 }),
      now: () => NOW,
      onReport: vi.fn(),
    });
    await job.handler({ chain: CHAIN, tick: 0 }, { signal: new AbortController().signal, attempt: 1 });
    // Three attended pools, one of them covered: two jobs, from one page of each of the three levels.
    expect(enqueueMany.mock.calls.map(([jobs]) => jobs.length).sort()).toEqual([0, 1, 1]);
  });

  it('schedules a trim for each enabled chain of the database, whether or not it has an RPC endpoint', async () => {
    await sql`UPDATE network.chains SET enabled = true WHERE chain_no = 1`.execute(stack.owner);
    const schedule = vi.fn();
    const job = createAttentionTrim({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { schedule } as unknown as Queues,
      chains: () => readEnabledChains(stack.as('worker')),
      settings: () => ({ tick_ms: 60_000, batch: 1 }),
      now: () => NOW,
      onReport: vi.fn(),
    });
    await job.schedule();
    expect(schedule.mock.calls).toEqual([['attention-trim', { chain: CHAIN, tick: 0 }, 60_000]]);
  });

  it('stops at its next checkpoint when the job is aborted', async () => {
    const aborted = new AbortController();
    aborted.abort(new Error('timed out'));
    const job = createAttentionTrim({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { enqueueMany: vi.fn() } as unknown as Queues,
      chains: async () => [CHAIN],
      settings: () => ({ tick_ms: 60_000, batch: 1 }),
      now: () => NOW,
      onReport: vi.fn(),
    });
    await expect(job.handler({ chain: CHAIN, tick: 0 }, { signal: aborted.signal, attempt: 1 })).rejects.toThrow(
      'timed out',
    );
  });
});
