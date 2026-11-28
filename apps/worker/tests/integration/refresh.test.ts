import { randomUUID } from 'node:crypto';
import type { Member, MemberResult } from '@invictus/chains';
import { dueFailKey, dueKey, poolKey } from '@invictus/contracts/internal';
import { type LivePort, livePort, markDue } from '@invictus/data';
import type { PoolTarget } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RefreshDeps, refreshOnce } from '../../src/loops/refresh/run.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const env = 'local';
const settings = {
  batch: 100,
  lookahead_ms: 1_000,
  retry: { base_ms: 100, cap_ms: 400 },
  max_attempts: 2,
  done_batch: 10,
} as const;
const word = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}` as const;
const ok = (value: bigint): MemberResult => ({ ok: true, data: word(value) });
// Pool ids are database bigints; a counter keeps each case on pools of its own.
let nextPool = 1_000_000;
const poolId = () => String(++nextPool);
const ref = (id: string) => id.replaceAll('-', '').padEnd(40, '0');
const target = (pool_id: string): PoolTarget => ({
  pool_id,
  deployment_id: 1,
  caip2: 'eip155:1',
  protocol: 'uniswap',
  variant: 'v3',
  pool_ref: ref(pool_id),
  token0: '22'.repeat(20),
  token1: '33'.repeat(20),
});

describe('refreshOnce', () => {
  let stack: Stack;
  let live: LivePort;
  beforeAll(async () => {
    stack = await openStack();
    live = livePort(stack.redis);
  }, 120_000);
  afterAll(() => stack.close());

  const setup = (read: (members: readonly Member[]) => MemberResult[], pools: string[]) => {
    const chain = randomUUID();
    const deps: RefreshDeps = {
      live,
      env,
      chain,
      settings,
      now: () => 10_000,
      targets: async (ids) => ids.filter((id) => pools.includes(id)).map(target),
      read: async (members) => ({ block: 77, results: read(members) }),
    };
    return { chain, deps };
  };
  const mark = (chain: string, members: [string, number][]) =>
    markDue(
      live,
      env,
      chain,
      members.map(([member, deadline]) => ({ member, deadline })),
      10,
    );

  it('publishes a pool once under the block, removes what it read, and reports overdue members first', async () => {
    const [a, b] = [poolId(), poolId()];
    const { chain, deps } = setup((members) => members.map(() => ok(5n)), [a, b]);
    await mark(chain, [
      [`${a}|fee-growth`, 9_000],
      [`${b}|fee-growth`, 10_500],
      [`${poolId()}|fee-growth`, 99_000],
    ]);
    expect(await refreshOnce(deps)).toEqual({ taken: 2, published: 2, overdue: 1, failed: 0, gaveUp: 0 });
    expect(await stack.redis.hgetall(poolKey(env, a))).toMatchObject({
      readRev: '0000000000000000077',
      fee_growth_global0: '5',
      fee_growth_global1: '5',
    });
    expect(await stack.redis.zcard(dueKey(env, chain))).toBe(1);
  });

  it('publishes every pool of a pass in one round trip', async () => {
    const pools = [poolId(), poolId(), poolId()];
    const { chain, deps } = setup((members) => members.map(() => ok(5n)), pools);
    await mark(
      chain,
      pools.map((pool) => [`${pool}|fee-growth`, 9_000]),
    );
    let trips = 0;
    const counted: LivePort = {
      ...live,
      run: async (...args) => (trips++, live.run(...args)),
      pipeline: async (calls) => (trips++, live.pipeline(calls)),
    };
    const result = await refreshOnce({ ...deps, live: counted });
    expect(result).toMatchObject({ taken: 3, published: 3 });
    // The pipeline of the three pools, plus the removal of what was read and nothing per pool.
    const perPool = trips;
    const extra = [poolId(), poolId(), poolId(), poolId(), poolId()];
    const second = setup((members) => members.map(() => ok(6n)), extra);
    await mark(
      second.chain,
      extra.map((pool) => [`${pool}|fee-growth`, 9_000]),
    );
    trips = 0;
    await refreshOnce({ ...second.deps, live: counted });
    expect(trips).toBe(perPool);
  });

  it('keeps a member marked again during the read', async () => {
    const pool = poolId();
    const { chain, deps } = setup((members) => members.map(() => ok(1n)), [pool]);
    await mark(chain, [[`${pool}|fee-growth`, 9_000]]);
    const reading = deps.read;
    await refreshOnce({
      ...deps,
      read: async (members) => {
        await mark(chain, [[`${pool}|fee-growth`, 8_000]]);
        return reading(members);
      },
    });
    expect(await stack.redis.zscore(dueKey(env, chain), `${pool}|fee-growth`)).toBe('8000');
  });

  it('fails only the member whose sub-call failed, retries it later and gives up after the attempts', async () => {
    const [good, bad] = [poolId(), poolId()];
    // The bad pool answers its second call with a failure.
    const { chain, deps } = setup(
      (members) => members.map((m, i) => (m.target === `0x${ref(bad)}` && i % 2 === 1 ? { ok: false } : ok(1n))),
      [good, bad],
    );
    await mark(chain, [
      [`${good}|fee-growth`, 9_000],
      [`${bad}|fee-growth`, 9_000],
    ]);
    const first = await refreshOnce(deps);
    expect(first).toMatchObject({ taken: 2, published: 1, failed: 1, gaveUp: 0 });
    expect(await stack.redis.zscore(dueKey(env, chain), `${bad}|fee-growth`)).toBe('10100');
    expect(await stack.redis.hget(dueFailKey(env, chain), `${bad}|fee-growth`)).toBe('1');
    const second = await refreshOnce({
      ...deps,
      now: () => 20_000,
      read: async (m) => ({ block: 78, results: m.map(() => ({ ok: false })) }),
    });
    expect(second).toMatchObject({ failed: 1, gaveUp: 1 });
    expect(await stack.redis.zcard(dueKey(env, chain))).toBe(0);
  });

  it('fails a member whose pool id the database cannot hold on its own, not the pass', async () => {
    const pool = poolId();
    const { chain, deps } = setup((members) => members.map(() => ok(1n)), [pool]);
    await mark(chain, [
      [`${pool}|fee-growth`, 9_000],
      ['not-a-pool|fee-growth', 9_000],
      ['99999999999999999999|fee-growth', 9_000],
    ]);
    expect(await refreshOnce(deps)).toMatchObject({ taken: 3, published: 1, failed: 2 });
  });
});
