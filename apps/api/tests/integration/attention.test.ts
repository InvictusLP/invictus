import { randomUUID } from 'node:crypto';
import { attentionKey, dueKey, FIELD_GROUPS, searchBudgetKey, searchMarkKey } from '@invictus/contracts/internal';
import { livePort } from '@invictus/data';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createAttention, type ShownPool } from '../../src/live/attention.ts';

import { defaultSettings } from '../../src/settings.ts';

let redis: Redis;
beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
});
afterAll(() => void redis.disconnect());

const NOW = 1_800_000_000_000;
const attentionOf = (overrides: Partial<(typeof defaultSettings)['api.attention']> = {}) =>
  createAttention({
    port: livePort(redis),
    env: 'local',
    now: () => NOW,
    settings: () => ({ ...defaultSettings['api.attention'], ...overrides }),
  });
const dueOf = async (chain: string) => {
  const due: Record<string, number> = {};
  for (const member of await redis.zrange(dueKey('local', chain), '0', '-1'))
    due[member] = Number(await redis.zscore(dueKey('local', chain), member));
  return due;
};

describe('heartbeatHot', () => {
  it('holds the pool hot and, on promotion, marks every group of it due now; a held pool is not marked again', async () => {
    const chain = `test:${randomUUID()}`;
    const pool = randomUUID();
    const attention = attentionOf();
    expect(await attention.heartbeatHot(chain, pool)).toBe('promoted');
    expect(Number(await redis.zscore(attentionKey('local', 'hot', chain), pool))).toBe(NOW + 60_000);
    expect(await dueOf(chain)).toEqual(Object.fromEntries(FIELD_GROUPS.map((group) => [`${pool}|${group}`, NOW])));
    await redis.del(dueKey('local', chain));
    expect(await attention.heartbeatHot(chain, pool)).toBe('held');
    expect(await dueOf(chain)).toEqual({});
  });
});

describe('markStale', () => {
  const shown = (pool: string, ageMs: number, chain: string): ShownPool => ({ chain, pool, asOfMs: NOW - ageMs });

  it('marks a pool past its bound once for a burst of searches, whoever searched', async () => {
    const chain = `test:${randomUUID()}`;
    const pool = randomUUID();
    const attention = attentionOf();
    const marked = await Promise.all(
      Array.from({ length: 30 }, (_, i) => attention.markStale(`user-${i}`, [shown(pool, 3_600_000, chain)])),
    );
    expect(marked.flat()).toEqual([pool]);
    expect(Object.keys(await dueOf(chain))).toHaveLength(FIELD_GROUPS.length);
  });

  it('claims every stale pool of a page in one round trip', async () => {
    const chain = `test:${randomUUID()}`;
    const real = livePort(redis);
    let trips = 0;
    const port = {
      ...real,
      command: async (words: readonly string[]) => (trips++, real.command(words)),
      pipeline: async (calls: Parameters<typeof real.pipeline>[0]) => (trips++, real.pipeline(calls)),
    };
    const attention = createAttention({
      port,
      env: 'local',
      now: () => NOW,
      settings: () => defaultSettings['api.attention'],
    });
    const pools = Array.from({ length: 12 }, () => randomUUID());
    const marked = await attention.markStale(
      `user-${randomUUID()}`,
      pools.map((pool) => shown(pool, 3_600_000, chain)),
    );
    expect(marked).toEqual(pools);
    // One trip for the claims, then the budget script and the due marks: none per pool.
    expect(trips).toBeLessThanOrEqual(1 + 1);
  });

  it('leaves out a pool still inside its bound', async () => {
    const chain = `test:${randomUUID()}`;
    expect(await attentionOf().markStale('u', [shown(randomUUID(), 1000, chain)])).toEqual([]);
    expect(await dueOf(chain)).toEqual({});
  });

  it('limits what one user may ask for each minute', async () => {
    const chain = `test:${randomUUID()}`;
    const pools = Array.from({ length: 5 }, () => randomUUID());
    const attention = attentionOf({ marksPerMinute: 2 });
    const user = randomUUID();
    const first = await attention.markStale(
      user,
      pools.map((pool) => shown(pool, 3_600_000, chain)),
    );
    expect(first).toEqual(pools.slice(0, 2));
    expect(await attention.markStale(user, [shown(pools[3] as string, 3_600_000, chain)])).toEqual([]);
  });

  it('charges the budget only for pools it claimed, and gives a budget without expiry one', async () => {
    const chain = `test:${randomUUID()}`;
    const [taken, fresh] = [randomUUID(), randomUUID()];
    const attention = attentionOf({ marksPerMinute: 1 });
    await attention.markStale('someone', [shown(taken, 3_600_000, chain)]);
    const user = randomUUID();
    expect(await attention.markStale(user, [shown(taken, 3_600_000, chain)])).toEqual([]);
    expect(await attention.markStale(user, [shown(fresh, 3_600_000, chain)])).toEqual([fresh]);
    expect(await redis.pttl(searchBudgetKey('local', user))).toBeGreaterThan(0);
    // A budget key that lost its expiry is given one by the next spend, not left to block the user for good.
    await redis.set(searchBudgetKey('local', user), '0');
    await attention.markStale(user, [shown(randomUUID(), 3_600_000, chain)]);
    expect(await redis.pttl(searchBudgetKey('local', user))).toBeGreaterThan(0);
  });

  it('releases the claims a spent budget refused, so the pools can be asked for again', async () => {
    const chain = `test:${randomUUID()}`;
    const pools = Array.from({ length: 3 }, () => randomUUID());
    const attention = attentionOf({ marksPerMinute: 3, markBatch: 1 });
    const user = randomUUID();
    await redis.set(searchBudgetKey('local', user), '2', 'PX', 60_000);
    expect(
      await attention.markStale(
        user,
        pools.map((pool) => shown(pool, 3_600_000, chain)),
      ),
    ).toEqual([pools[0]]);
    expect(
      await redis.exists(searchMarkKey('local', pools[1] as string), searchMarkKey('local', pools[2] as string)),
    ).toBe(0);
  });
});
