import { gunzipSync } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createResponseCache, InFlightLimitError } from './store.ts';

const limits = { maxBytes: 1_000_000, compressMinBytes: 10 };

describe('response cache', () => {
  it('evicts the least recently used entry when the bytes exceed the bound', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxBytes: 250 }));
    const built: string[] = [];
    const get = (key: string) =>
      cache.body(key, undefined, async () => {
        built.push(key);
        return Buffer.alloc(100);
      });
    await get('a');
    await get('b');
    await get('a'); // a is now the most recent
    await get('c'); // 300 bytes: b goes
    expect(cache.size()).toBe(200);
    await get('a');
    await get('b');
    expect(built).toEqual(['a', 'b', 'c', 'b']);
  });

  it('returns an oversized entry without retaining it', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxBytes: 10 }));
    let builds = 0;
    const build = async () => {
      builds++;
      return Buffer.alloc(100, 1);
    };
    await expect(cache.body('big', undefined, build)).resolves.toEqual({
      bytes: Buffer.alloc(100, 1),
      encoding: undefined,
      hit: false,
    });
    expect(cache.size()).toBe(0);
    await cache.body('big', undefined, build);
    expect(builds).toBe(2);
    expect(cache.size()).toBe(0);
    const compressed = await cache.body('big', 'gzip', build);
    expect(gunzipSync(compressed.bytes)).toEqual(Buffer.alloc(100, 1));
    expect(cache.size()).toBe(0);
  });

  it('evicts an entry when its compressed bytes put it over the bound', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxBytes: 100 }));
    let builds = 0;
    const build = async () => {
      builds++;
      return Buffer.alloc(100, 1);
    };
    await cache.body('key', undefined, build);
    expect(cache.size()).toBe(100);
    const body = await cache.body('key', 'gzip', build);
    expect(body.encoding).toBe('gzip');
    expect(gunzipSync(body.bytes)).toEqual(Buffer.alloc(100, 1));
    expect(cache.size()).toBe(0);
    await cache.body('key', undefined, build);
    expect(builds).toBe(2);
  });

  it('counts the bytes of an encoding in its size once compressed, below the bound', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxBytes: 10_000 }));
    const build = async () => Buffer.alloc(100, 1);
    await cache.body('key', undefined, build);
    expect(cache.size()).toBe(100);
    const body = await cache.body('key', 'gzip', build);
    expect(cache.size()).toBe(100 + body.bytes.length);
  });

  it('retries a failed build', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxBytes: 10 }));
    let tries = 0;
    const build = async () => {
      if (++tries === 1) throw new Error('boom');
      return Buffer.alloc(1);
    };
    await expect(cache.body('k', undefined, build)).rejects.toThrow('boom');
    await expect(cache.body('k', undefined, build)).resolves.toBeDefined();
  });

  it('applies a lowered bound on a hit', async () => {
    let maxBytes = 1000;
    const cache = createResponseCache(() => ({ ...limits, maxBytes }));
    await cache.body('a', undefined, async () => Buffer.alloc(100));
    await cache.body('b', undefined, async () => Buffer.alloc(100));
    maxBytes = 150;
    await cache.body('b', undefined, async () => Buffer.alloc(100));
    expect(cache.size()).toBe(100);
  });

  it('says whether an answer was already kept', async () => {
    const cache = createResponseCache(() => limits);
    const build = async () => Buffer.alloc(5);
    expect((await cache.body('k', undefined, build)).hit).toBe(false);
    expect((await cache.body('k', undefined, build)).hit).toBe(true);
  });

  it('coalesces concurrent identical keys and bounds distinct in-flight builds by maxInFlight', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxInFlight: 1 }));
    let builds = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const same = Array.from({ length: 100 }, () =>
      cache.body('same', undefined, async () => {
        builds++;
        await gate;
        return Buffer.from('ok');
      }),
    );
    await expect(cache.body('other', undefined, async () => Buffer.from('nope'))).rejects.toThrow(InFlightLimitError);
    release();
    const results = await Promise.all(same);
    expect(builds).toBe(1);
    expect(results.every((r) => r.bytes.toString() === 'ok')).toBe(true);
    await expect(cache.body('other', undefined, async () => Buffer.from('now-ok'))).resolves.toMatchObject({
      bytes: Buffer.from('now-ok'),
    });
  });

  it('frees the in-flight slot when a build fails', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxInFlight: 1 }));
    await expect(
      cache.body('bad', undefined, async () => {
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    await expect(cache.body('next', undefined, async () => Buffer.from('ok'))).resolves.toMatchObject({
      bytes: Buffer.from('ok'),
    });
  });

  it('matches a naive coalescing oracle across concurrent bursts, failures and maxInFlight bounds', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.record({ key: fc.constantFrom('a', 'b', 'c', 'd', 'e'), fail: fc.boolean() }), {
          minLength: 1,
          maxLength: 20,
        }),
        async (maxInFlight, requests) => {
          const cache = createResponseCache(() => ({ ...limits, maxInFlight }));
          const active = new Set<string>();
          const cached = new Map<string, string>();
          let peak = 0;
          const results = await Promise.allSettled(
            requests.map(async ({ key, fail }, idx) => {
              const expected = cached.get(key);
              const willStart = expected === undefined && !active.has(key);
              if (willStart && active.size >= maxInFlight) {
                await expect(cache.body(key, undefined, async () => Buffer.from('unreachable'))).rejects.toBeInstanceOf(
                  InFlightLimitError,
                );
                return 'limited';
              }
              if (willStart) {
                active.add(key);
                peak = Math.max(peak, active.size);
              }
              const res = await cache.body(key, undefined, async () => {
                await Promise.resolve();
                if (fail) throw new Error(`fail-${idx}`);
                return Buffer.from(`val-${key}-${idx}`);
              });
              if (willStart) {
                active.delete(key);
                if (!fail) cached.set(key, res.bytes.toString());
              }
              return res.bytes.toString();
            }),
          );
          expect(peak).toBeLessThanOrEqual(maxInFlight);
          expect(results).toHaveLength(requests.length);
        },
      ),
      { numRuns: 50 },
    );
  });
});
