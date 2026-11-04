import { randomUUID } from 'node:crypto';
import type { MemberResult } from '@invictus/chains';
import { poolKey, watermarkKey } from '@invictus/contracts/internal';
import { heartbeat, type LivePort } from '@invictus/data';
import type { PoolTarget } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type AntiEntropyDeps, antiEntropyOnce } from '../../src/loops/anti-entropy/run.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const env = 'local';
const BLOCK = 500;
const word = (value: bigint) => value.toString(16).padStart(64, '0');
// slot0 at tick 0 (price 1), then the pool's liquidity.
const slot0: MemberResult = { ok: true, data: `0x${[1n << 96n, 0n, 0n, 1n, 1n, 0n, 1n].map(word).join('')}` };
const liquidity = (value: bigint): MemberResult => ({ ok: true, data: `0x${word(value)}` });
const target = (pool_id: string): PoolTarget => ({
  pool_id,
  deployment_id: 7,
  caip2: 'eip155:1',
  protocol: 'uniswap',
  variant: 'v3',
  pool_ref: pool_id.replaceAll('-', '').padEnd(40, '0'),
  token0: '22'.repeat(20),
  token1: '33'.repeat(20),
});

describe('antiEntropyOnce', () => {
  let stack: Stack;
  let live: LivePort;
  beforeAll(async () => {
    stack = await openStack();
    live = {
      run: (script, keys, args) => stack.redis.eval(script, keys.length, ...keys, ...args),
      command: (words) => stack.redis.call(words[0] as string, ...(words.slice(1) as string[])),
    };
  }, 120_000);
  afterAll(() => stack.close());

  const setup = async (
    pools: Record<string, Record<string, string>>,
    answers: MemberResult[] = [slot0, liquidity(9n)],
  ) => {
    const chain = randomUUID();
    await stack.redis.hset(watermarkKey(env, chain), { block: String(BLOCK), blockTimeMs: '1', flushedAtMs: '2' });
    for (const [pool, fields] of Object.entries(pools)) {
      await heartbeat(live, env, 'warm', chain, pool, 1_000_000);
      if (Object.keys(fields).length > 0) await stack.redis.hset(poolKey(env, pool), fields);
    }
    const record = vi.fn(async () => undefined);
    const deps: AntiEntropyDeps = {
      live,
      env,
      chain,
      level: 'warm',
      signal: new AbortController().signal,
      offset: 0,
      batch: 10,
      now: () => 1_000,
      targets: async (ids) => ids.map(target),
      readAt: async (members, block) => {
        expect(block).toBe(BLOCK);
        return members.flatMap((_, i) => [answers[i % answers.length] as MemberResult]);
      },
      record,
    };
    return { chain, deps, record };
  };
  const match = { sqrt_price: (1n << 96n).toString(), tick: '0', liquidity: '9' };

  it('counts a match and writes nothing but the pass summary', async () => {
    const pool = randomUUID();
    const { deps, record } = await setup({ [pool]: match });
    expect(await antiEntropyOnce(deps)).toEqual({
      taken: 1,
      protocols: { uniswap: { checked: 1, mismatched: 0 } },
      unreadable: 0,
      skipped: false,
    });
    expect(record).toHaveBeenCalledExactlyOnceWith(
      { deployment_id: 7, name: 'pool_state', at_block: String(BLOCK), checked: 1 },
      [],
    );
    expect(await stack.redis.hget(poolKey(env, pool), 'readRev')).toBeNull();
  });

  it('records one check with its mismatches and repairs the pool once', async () => {
    const pool = randomUUID();
    const { deps, record } = await setup({ [pool]: { ...match, liquidity: '8' } });
    const report = await antiEntropyOnce(deps);
    expect(report.protocols).toEqual({ uniswap: { checked: 1, mismatched: 1 } });
    expect(record).toHaveBeenCalledExactlyOnceWith(
      { deployment_id: 7, name: 'pool_state', at_block: String(BLOCK), checked: 1 },
      [{ subject: pool, field: 'liquidity', stored: '8', onchain: '9' }],
    );
    expect(await stack.redis.hgetall(poolKey(env, pool))).toMatchObject({ ...match, readRev: '0000000000000000500' });
  });

  it('drops the pass, writing nothing, when there is no watermark or it moves during the read', async () => {
    const pool = randomUUID();
    const first = await setup({ [pool]: { ...match, tick: '3' } });
    await stack.redis.del(watermarkKey(env, first.deps.chain));
    expect(await antiEntropyOnce(first.deps)).toMatchObject({ taken: 1, skipped: true });

    const second = await setup({ [pool]: { ...match, tick: '3' } });
    const moved = await antiEntropyOnce({
      ...second.deps,
      readAt: async (members, block) => {
        await stack.redis.hset(watermarkKey(env, second.deps.chain), {
          block: String(BLOCK + 1),
          blockTimeMs: '1',
          flushedAtMs: '2',
        });
        return second.deps.readAt(members, block);
      },
    });
    expect(moved.skipped).toBe(true);
    expect(first.record).not.toHaveBeenCalled();
    expect(second.record).not.toHaveBeenCalled();
    expect(await stack.redis.hget(poolKey(env, pool), 'readRev')).toBeNull();
  });

  it('leaves a pool whose call failed out of the comparison', async () => {
    const { deps, record } = await setup({ [randomUUID()]: match }, [{ ok: false }]);
    expect(await antiEntropyOnce(deps)).toMatchObject({ taken: 1, protocols: {}, unreadable: 1, skipped: false });
    expect(record).not.toHaveBeenCalled();
  });

  it('pages a level and reports an empty page when it is exhausted', async () => {
    const { deps } = await setup({ [randomUUID()]: match, [randomUUID()]: match, [randomUUID()]: match });
    expect((await antiEntropyOnce({ ...deps, batch: 2 })).taken).toBe(2);
    expect((await antiEntropyOnce({ ...deps, batch: 2, offset: 2 })).taken).toBe(1);
    expect((await antiEntropyOnce({ ...deps, batch: 2, offset: 3 })).taken).toBe(0);
  });

  it('writes nothing once the lease signal has aborted', async () => {
    const { deps, record } = await setup({ [randomUUID()]: { ...match, tick: '3' } });
    const lost = new AbortController();
    await expect(
      antiEntropyOnce({
        ...deps,
        signal: lost.signal,
        readAt: async (members, block) => {
          lost.abort(new Error('lease lost'));
          return deps.readAt(members, block);
        },
      }),
    ).rejects.toThrow('lease lost');
    expect(record).not.toHaveBeenCalled();
  });
});
