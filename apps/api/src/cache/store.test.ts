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

  it('keeps an oversized entry rather than looping, and a failed build is retried', async () => {
    const cache = createResponseCache(() => ({ ...limits, maxBytes: 10 }));
    await cache.body('big', undefined, async () => Buffer.alloc(100));
    expect(cache.size()).toBe(100);
    let tries = 0;
    const build = async () => {
      if (++tries === 1) throw new Error('boom');
      return Buffer.alloc(1);
    };
    await expect(cache.body('k', undefined, build)).rejects.toThrow('boom');
    await expect(cache.body('k', undefined, build)).resolves.toBeDefined();
  });
});
