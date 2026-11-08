import type { Measured } from '@invictus/contracts';
import { describe, expect, it, vi } from 'vitest';
import { livePort, type RedisConnection } from './port.ts';
import { publishTokenPrices } from './token-price.ts';

const prices = new Map<string, Measured<string>>(
  ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((token) => [token, { status: 'exact', value: '1', observedAt: 1 }]),
);

describe('publishTokenPrices failures', () => {
  it('reports pushes before and after a failed call and from earlier chunks, then stops', async () => {
    const boom = new Error('failed call');
    const exec = vi
      .fn()
      .mockResolvedValueOnce([
        [null, 1],
        [null, 0],
        [null, 1],
      ])
      .mockResolvedValueOnce([
        [null, 1],
        [boom, 1],
        [null, 1],
      ]);
    const redis = {
      eval: async () => 0,
      call: async () => 0,
      pipeline: () => ({ eval: vi.fn(), call: vi.fn(), exec }),
    } satisfies RedisConnection;
    await expect(publishTokenPrices(livePort(redis), 'local', 7, prices, 3)).rejects.toMatchObject({
      name: 'TokenPricesPublishError',
      pushed: ['a', 'c', 'd', 'f'],
      cause: { name: 'PipelineError', cause: boom },
    });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('keeps earlier pushes when a later pipeline has no results', async () => {
    const exec = vi
      .fn()
      .mockResolvedValueOnce([
        [null, 1],
        [null, 0],
        [null, 1],
      ])
      .mockResolvedValueOnce(null);
    const redis = {
      eval: async () => 0,
      call: async () => 0,
      pipeline: () => ({ eval: vi.fn(), call: vi.fn(), exec }),
    } satisfies RedisConnection;
    await expect(publishTokenPrices(livePort(redis), 'local', 7, prices, 3)).rejects.toMatchObject({
      pushed: ['a', 'c'],
      cause: { message: 'Pipeline returned no results' },
    });
    expect(exec).toHaveBeenCalledTimes(2);
  });
});
