import { describe, expect, it } from 'vitest';
import { livePort, type RedisConnection } from './port.ts';

type Step = readonly [Error | null, unknown];

/** An ioredis stand-in that counts how many times the connection is used, and what each use carried. */
const fakeRedis = (answers: readonly Step[] | null) => {
  const trips: string[][] = [];
  const queued: string[] = [];
  const batch = {
    eval: (...args: unknown[]) => void queued.push(`eval ${String(args[1])} ${args.slice(2).join(' ')}`),
    call: (...args: unknown[]) => void queued.push(`call ${args.join(' ')}`),
    exec: async () => {
      trips.push([...queued]);
      return answers;
    },
  };
  return {
    redis: { eval: async () => 0, call: async () => 0, pipeline: () => batch } satisfies RedisConnection,
    trips,
  };
};

describe('livePort pipeline', () => {
  it('sends scripts and commands in one trip and returns the answers in order', async () => {
    const { redis, trips } = fakeRedis([
      [null, 1],
      [null, 'v'],
    ]);
    const answers = await livePort(redis).pipeline([
      { script: 'return 1', keys: ['k'], args: ['a', 'b'] },
      { words: ['GET', 'k'] },
    ]);
    expect(answers).toEqual([1, 'v']);
    expect(trips).toEqual([['eval 1 k a b', 'call GET k']]);
  });

  it('rejects when the batch returns no results', async () => {
    const { redis } = fakeRedis(null);
    await expect(livePort(redis).pipeline([{ words: ['PING'] }])).rejects.toThrow('Pipeline returned no results');
  });

  it.each([0, 2])('rejects when one call receives %i answers', async (count) => {
    const { redis } = fakeRedis(Array.from({ length: count }, (): Step => [null, 'PONG']));
    await expect(livePort(redis).pipeline([{ words: ['PING'] }])).rejects.toThrow(
      'Pipeline result count does not match call count',
    );
  });

  it('makes no trip for no calls', async () => {
    const { redis, trips } = fakeRedis([]);
    expect(await livePort(redis).pipeline([])).toEqual([]);
    expect(trips).toEqual([]);
  });

  it('retains every answer and the first failure, after the whole batch was sent', async () => {
    const boom = new Error('boom');
    const { redis, trips } = fakeRedis([
      [null, 1],
      [boom, undefined],
      [new Error('later'), undefined],
    ]);
    await expect(
      livePort(redis).pipeline([{ words: ['PING'] }, { words: ['BAD'] }, { words: ['BAD2'] }]),
    ).rejects.toMatchObject({
      name: 'PipelineError',
      cause: boom,
      answers: [
        [null, 1],
        [boom, undefined],
        [expect.any(Error), undefined],
      ],
    });
    expect(trips).toHaveLength(1);
    expect(trips[0]).toHaveLength(3);
  });
});
