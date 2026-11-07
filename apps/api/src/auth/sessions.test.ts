import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { revokeCached } from './sessions.ts';

function redisResult(results: [Error | null, unknown][] | null) {
  const pipeline = {
    hset: () => pipeline,
    pexpire: () => pipeline,
    publish: () => pipeline,
    exec: async () => results,
  };
  return { multi: () => pipeline } as unknown as Redis;
}

describe('revokeCached', () => {
  it.each([0, 1, 2, 3])('rejects a command error at result %s, including a later tombstone', async (index) => {
    const error = new Error('Redis command failed');
    const results: [Error | null, unknown][] = Array.from({ length: 6 }, () => [null, 1]);
    results[index] = [error, null];
    await expect(revokeCached(redisResult(results), 'local', ['first', 'second'], 1000)).rejects.toBe(error);
  });

  it('rejects an aborted transaction', async () => {
    await expect(revokeCached(redisResult(null), 'local', ['first'], 1000)).rejects.toThrow('aborted');
  });

  it('accepts successful command results', async () => {
    await expect(
      revokeCached(
        redisResult([
          [null, 1],
          [null, 1],
          [null, 0],
        ]),
        'local',
        ['first'],
        1000,
      ),
    ).resolves.toBeUndefined();
  });
});
