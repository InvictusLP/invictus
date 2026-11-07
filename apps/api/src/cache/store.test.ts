import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createResponseCache } from './store.ts';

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
});
