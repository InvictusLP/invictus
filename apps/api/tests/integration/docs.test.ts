import { readFileSync } from 'node:fs';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

const file = JSON.parse(readFileSync(new URL('../../../../packages/contracts/openapi.json', import.meta.url), 'utf8'));
let redis: Redis;
beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
});
afterAll(() => {
  redis.disconnect();
});

const open = (publicOrigin?: string) =>
  buildServer({
    kind: 'public',
    services: {
      pool: { waitingCount: 0 },
      redis,
      ping: async () => true,
      readSettings: async () => [],
      close: async () => undefined,
    } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
    ...serverBase,
    // The caller's address comes from the header, so each test has its own rate-limit bucket.
    trustProxy: '127.0.0.1',
    ...(publicOrigin ? { publicOrigin } : {}),
  });
let n = 0;
const from = () => ({ 'x-forwarded-for': `10.9.${Math.floor(++n / 250)}.${n % 250}` });

describe('the API reference', () => {
  it('serves /openapi.json equal to the contract file, with no servers when no public origin is set', async () => {
    const res = await (await open()).inject({ url: '/openapi.json', headers: from() });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.json()).toEqual(file);
  });

  it('names the API origin as the only server when one is configured, and changes nothing else', async () => {
    const res = await (await open('https://api.example.com')).inject({ url: '/openapi.json', headers: from() });
    expect(res.json()).toEqual({ ...file, servers: [{ url: 'https://api.example.com' }] });
  });

  it("serves /docs as HTML whose scripts and styles are this API's own, all answered", async () => {
    const app = await open();
    const headers = from();
    const page = await app.inject({ url: '/docs/', headers });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    const assets = [...page.body.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1] as string);
    expect(assets.length).toBeGreaterThan(2);
    for (const asset of assets) {
      expect(asset, 'an asset from another origin').not.toMatch(/^(?:[a-z]+:)?\/\//i);
      const res = await app.inject({ url: new URL(asset, 'http://api.test/docs/').pathname, headers });
      expect(res.statusCode, asset).toBe(200);
    }
    // The UI reads the same document from this origin.
    expect((await app.inject({ url: '/docs/json', headers })).json()).toEqual(file);
  });

  it('scopes a CSP with no third-party origin to /docs, and gives no other route that policy', async () => {
    const app = await open('https://api.example.com');
    const headers = from();
    const csp = (await app.inject({ url: '/docs/', headers })).headers['content-security-policy'] as string;
    expect(csp).toBeTruthy();
    const sources = csp.split(';').flatMap((directive) => directive.trim().split(/\s+/).slice(1));
    for (const source of sources) {
      // Keywords, hashes, data: images and this origin only: no host, no scheme wildcard.
      expect(source, csp).toMatch(/^('self'|'none'|'sha256-[A-Za-z0-9+/=]+'|data:)$/);
    }
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(csp).toContain("frame-ancestors 'none'");
    for (const url of ['/livez', '/v1/search', '/openapi.json'])
      expect((await app.inject({ url, headers })).headers['content-security-policy'], url).toBeUndefined();
  });

  it('is on the public listener only, and rate limits the page and the document like any route', async () => {
    const internal = await buildServer({
      kind: 'internal',
      services: {
        pool: { waitingCount: 0 },
        redis,
        ping: async () => true,
        readSettings: async () => [],
        close: async () => undefined,
      } as unknown as Services,
      log: silentLog,
      lifecycle: { draining: false },
      ...serverBase,
    });
    expect((await internal.inject({ url: '/docs/' })).statusCode).toBe(404);
    expect((await internal.inject({ url: '/openapi.json' })).statusCode).toBe(404);

    const app = await open();
    const headers = from();
    const codes: number[] = [];
    for (let i = 0; i < 60; i++) codes.push((await app.inject({ url: '/openapi.json', headers })).statusCode);
    expect(codes).toContain(429);
    expect(codes[0]).toBe(200);
  });
});
