import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';
import { ENCODINGS } from '../cache/store.ts';
import { canonical, chooseEncoding, etagOf } from './cache.ts';

const answer = { chains: [], asOf: 1 };
const policy = { maxAgeSeconds: 2, staleWhileRevalidateSeconds: 10, version: () => 'v1' };

function served(run = async () => answer, strict = true) {
  const app = bareServer();
  const calls = { run: 0 };
  serve(
    app,
    'getNetworkStatus',
    async () => {
      calls.run++;
      return run();
    },
    { cache: policy, strict },
  );
  return { app, calls };
}

describe('a cached public answer', () => {
  it('carries max-age, an ETag and Vary', async () => {
    const { app } = served();
    const res = await app.inject('/v1/network');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=2, stale-while-revalidate=10');
    expect(res.headers.etag).toMatch(/^"[\w-]{22}"$/);
    expect(res.headers.vary).toBe('Accept-Encoding');
    expect(res.json()).toEqual(answer);
  });

  it('is a 304 without running the handler when If-None-Match matches', async () => {
    const { app, calls } = served();
    const { etag } = (await app.inject('/v1/network')).headers;
    const res = await app.inject({ url: '/v1/network', headers: { 'if-none-match': `W/${etag}` } });
    expect(res.statusCode).toBe(304);
    expect(res.body).toBe('');
    expect(calls.run).toBe(1);
  });

  it('runs the handler once for 100 concurrent misses and none for a hit', async () => {
    const { app, calls } = served(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer;
    });
    const responses = await Promise.all(Array.from({ length: 100 }, () => app.inject('/v1/network')));
    expect(new Set(responses.map(({ body }) => body)).size).toBe(1);
    await app.inject('/v1/network');
    expect(calls.run).toBe(1);
  });

  it('compresses once per encoding, for a body above the minimum only', async () => {
    const big = { chains: [], asOf: 1, note: 'x'.repeat(500) };
    const { app } = served(async () => big as typeof answer, false);
    const decode = { zstd: zstdDecompressSync, br: brotliDecompressSync, gzip: gunzipSync } as const;
    for (const encoding of ['zstd', 'br', 'gzip'] as const) {
      const res = await app.inject({ url: '/v1/network', headers: { 'accept-encoding': encoding } });
      expect(res.headers['content-encoding']).toBe(encoding);
      expect(JSON.parse(decode[encoding](res.rawPayload).toString())).toEqual(big);
    }
  });

  it('sends a small body uncompressed', async () => {
    const { app } = served();
    const res = await app.inject({ url: '/v1/network', headers: { 'accept-encoding': 'zstd' } });
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('is a 500 problem when the answer breaks its schema, and is not cached', async () => {
    const { app, calls } = served(async () => ({ nope: true }) as never);
    for (let i = 0; i < 2; i++) {
      const res = await app.inject('/v1/network');
      expect(res.statusCode).toBe(500);
      expect(res.json().code).toBe('invalid_output');
    }
    expect(calls.run).toBe(2);
  });
});

describe('cache keys', () => {
  it('canonical input ignores key order; a new version is a new etag', () => {
    expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
    expect(etagOf('op', { a: 1 }, 'v1')).not.toBe(etagOf('op', { a: 1 }, 'v2'));
    expect(etagOf('op', { a: 1, b: 2 }, 'v')).toBe(etagOf('op', { b: 2, a: 1 }, 'v'));
  });

  it('chooses zstd over br over gzip and honours q=0', () => {
    expect(chooseEncoding('gzip, br, zstd')).toBe('zstd');
    expect(chooseEncoding('gzip, br')).toBe('br');
    expect(chooseEncoding('zstd;q=0, gzip')).toBe('gzip');
    expect(chooseEncoding('gzip;q=0.5, br;q=0.9')).toBe('br');
    // A wildcard accepts any: our first preference.
    expect(chooseEncoding('*')).toBe('zstd');
    expect(chooseEncoding('identity')).toBeUndefined();
    expect(chooseEncoding(undefined)).toBeUndefined();
  });
});

describe('cache properties', () => {
  const reordered = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(reordered)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, v]) => [key, reordered(v)]),
          )
        : value;

  it('canonical never changes with key order', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(canonical(reordered(value))).toBe(canonical(value));
      }),
    );
  });

  it('chooseEncoding picks the highest quality, then our order, against a naive oracle', () => {
    const name = fc.constantFrom('zstd', 'br', 'gzip', 'deflate', 'identity', '*', 'ZSTD', 'Gzip');
    const weight = fc.option(fc.constantFrom('0', '0.1', '0.5', '0.9', '1'), { nil: undefined });
    const entries = fc.array(fc.tuple(name, weight), { maxLength: 6 });
    const oracle = (list: readonly (readonly [string, string | undefined])[]): string | undefined => {
      const q = (target: string): number => {
        const hit = list.find(([n]) => n.toLowerCase() === target) ?? list.find(([n]) => n === '*');
        return hit === undefined ? 0 : Number(hit[1] ?? 1);
      };
      const ranked = ENCODINGS.map((encoding, order) => ({ encoding, order, q: q(encoding) }))
        .filter((candidate) => candidate.q > 0)
        .sort((a, b) => b.q - a.q || a.order - b.order);
      return ranked[0]?.encoding;
    };
    fc.assert(
      fc.property(entries, (list) => {
        const header = list.map(([n, q]) => (q === undefined ? n : `${n};q=${q}`)).join(', ');
        expect(chooseEncoding(header)).toBe(oracle(list));
      }),
    );
  });
});

describe('If-None-Match', () => {
  it('matches `*`, a list of tags and weak tags, and nothing else', async () => {
    const { app } = served();
    const { etag } = (await app.inject('/v1/network')).headers;
    const status = async (value: string) =>
      (await app.inject({ url: '/v1/network', headers: { 'if-none-match': value } })).statusCode;
    expect(await status('*')).toBe(304);
    expect(await status(`"other", ${etag}`)).toBe(304);
    expect(await status(`W/"other", W/${etag}`)).toBe(304);
    expect(await status('"other"')).toBe(200);
  });
});
