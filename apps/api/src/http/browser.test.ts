import { describe, expect, it } from 'vitest';
import { fakeServices, serverBase, silentLog, webOrigin } from '../../tests/fakes/services.ts';
import { buildServer } from '../server.ts';
import { defaultSettings } from '../settings.ts';

const open = (kind: 'public' | 'internal') =>
  buildServer({ kind, services: fakeServices(), log: silentLog, lifecycle: { draining: false }, ...serverBase });
const cors = (headers: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith('access-control-')));

describe('security headers', () => {
  it("keep today's set on the public listener, with HSTS, and no CSP on a JSON answer", async () => {
    const { headers } = await (await open('public')).inject('/livez');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['cross-origin-resource-policy']).toBe('same-site');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(headers['x-frame-options']).toBeDefined();
    expect(headers['content-security-policy']).toBeUndefined();
  });

  it('leave HSTS off the internal listener', async () => {
    const { headers } = await (await open('internal')).inject('/livez');
    expect(headers['strict-transport-security']).toBeUndefined();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['cross-origin-resource-policy']).toBe('same-site');
  });
});

describe('CORS on the public listener', () => {
  it("answers the preflight of the web origin with that origin, credentials and the contract's methods and headers", async () => {
    const res = await (await open('public')).inject({
      method: 'OPTIONS',
      url: '/v1/network',
      headers: {
        origin: webOrigin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type, idempotency-key',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(webOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-methods']).toBe('GET, POST, PATCH, DELETE');
    expect(res.headers['access-control-allow-headers']).toBe('content-type, idempotency-key');
    expect(res.headers['access-control-max-age']).toBe(String(defaultSettings['api.cors'].maxAgeSeconds));
  });

  it('marks a credentialed read from the web origin and exposes what a page may read', async () => {
    const res = await (await open('public')).inject({ url: '/livez', headers: { origin: webOrigin } });
    expect(res.headers['access-control-allow-origin']).toBe(webOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-expose-headers']).toBe('retry-after, etag, traceparent');
    expect(res.headers.vary).toContain('Origin');
  });

  it('gives another origin no CORS header at all, on a read and on a preflight, never a wildcard or its own origin', async () => {
    const app = await open('public');
    for (const origin of [
      'https://evil.test',
      'https://app.invictus.test.evil.test',
      'null',
      webOrigin.replace('https', 'http'),
    ]) {
      const read = await app.inject({ url: '/livez', headers: { origin } });
      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/v1/network',
        headers: { origin, 'access-control-request-method': 'GET' },
      });
      expect(cors(read.headers), origin).toEqual({});
      expect(cors(preflight.headers), origin).toEqual({});
    }
  });

  it('refuses a write from another origin, and from no origin', async () => {
    const app = await open('public');
    for (const headers of [{ origin: 'https://evil.test' }, {}])
      for (const url of ['/v1/me/alerts', '/v1/operations'])
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              headers: { ...headers, 'content-type': 'application/json' },
              payload: '{}',
            })
          ).statusCode,
          url,
        ).toBe(403);
  });

  it('is not on the internal listener', async () => {
    const res = await (await open('internal')).inject({ url: '/livez', headers: { origin: webOrigin } });
    expect(cors(res.headers)).toEqual({});
  });
});
