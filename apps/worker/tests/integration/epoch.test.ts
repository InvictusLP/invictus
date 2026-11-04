import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureEpoch, epochKey } from '../../src/epoch.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

describe('epoch', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());

  const check = (rebuild: () => Promise<void>) =>
    ensureEpoch({ db: stack.as('worker'), redis: stack.redis, prefix: stack.prefix, rebuild });

  it('rebuilds on the first start, leaves an intact queue alone, and rebuilds again after the queue is lost', async () => {
    const rebuild = vi.fn(async () => undefined);
    expect(await check(rebuild)).toBe('rebuilt');
    expect(await check(rebuild)).toBe('intact');
    expect(rebuild).toHaveBeenCalledTimes(1);

    await stack.redis.del(epochKey(stack.prefix));
    expect(await check(rebuild)).toBe('rebuilt');
    expect(rebuild).toHaveBeenCalledTimes(2);
    expect(await check(rebuild)).toBe('intact');
  });

  it('settles on one epoch when two processes start at once on a lost queue', async () => {
    await stack.redis.del(epochKey(stack.prefix));
    const rebuild = vi.fn(async () => undefined);
    const results = await Promise.all([check(rebuild), check(rebuild)]);
    expect(results).toEqual(['rebuilt', 'rebuilt']);
    const held = await stack.redis.get(epochKey(stack.prefix));
    const { rows } = await sql<{ epoch: string }>`SELECT epoch::text FROM system.queue_epoch`.execute(stack.owner);
    expect(rows).toEqual([{ epoch: held }]);
    expect(await check(rebuild)).toBe('intact');
  });

  it('does not write either epoch when the rebuild fails, so the next start rebuilds again', async () => {
    await stack.redis.del(epochKey(stack.prefix));
    await expect(
      check(async () => {
        throw new Error('rebuild failed');
      }),
    ).rejects.toThrow('rebuild failed');
    expect(await stack.redis.get(epochKey(stack.prefix))).toBeNull();
    expect(await check(async () => undefined)).toBe('rebuilt');
  });
});
