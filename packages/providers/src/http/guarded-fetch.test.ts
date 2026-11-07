import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type HostileServer, startHostileServer } from '../../tests/fakes/hostile-server.ts';
import { type FetchOptions, GuardedFetchError, guardedFetch } from './guarded-fetch.ts';

const PUBLIC = '93.184.216.34';
const hosts: Record<string, string[]> = {
  'good.test': [PUBLIC],
  'other.test': [PUBLIC],
  'loopback.test': ['127.0.0.1'],
  'metadata.test': ['169.254.169.254'],
  'v6.test': ['::1'],
  'mixed.test': [PUBLIC, '10.0.0.5'],
  'empty.test': [],
};

let server: HostileServer;
beforeAll(async () => {
  server = await startHostileServer();
});
afterAll(() => server.close());

const get = (url: string, extra: Partial<FetchOptions> = {}) =>
  guardedFetch(url, {
    contentTypes: ['application/json'],
    resolve: async (host) => {
      const found = hosts[host];
      if (!found) throw new Error('NXDOMAIN');
      return found;
    },
    transport: server.transport,
    ...extra,
  });

const refused = async (url: string, code: string, extra: Partial<FetchOptions> = {}) => {
  const error = await get(url, extra).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GuardedFetchError);
  expect((error as GuardedFetchError).code).toBe(code);
  return error as GuardedFetchError;
};

describe('guardedFetch address and scheme checks', () => {
  it('reads a public host through the address it checked', async () => {
    const result = await get('https://good.test/json');
    expect(result.status).toBe(200);
    expect(result.lastModified).toBe('Fri, 06 Nov 2026 19:33:11 GMT');
    expect(new TextDecoder().decode(result.body)).toBe('{"ok":true}');
    expect(server.pinned.at(-1)).toBe(PUBLIC);
  });

  it.each([
    ['loopback', 'https://loopback.test/json'],
    ['cloud metadata', 'https://metadata.test/json'],
    ['IPv6 loopback', 'https://v6.test/json'],
    ['a host with one private address among public ones (DNS rebinding)', 'https://mixed.test/json'],
  ])('refuses %s', async (_name, url) => {
    await refused(url, 'blocked-address');
  });

  it.each([
    ['http://good.test/json', 'scheme'],
    ['ftp://good.test/x', 'scheme'],
    ['file:///etc/passwd', 'scheme'],
    ['not a url', 'scheme'],
    ['https://127.0.0.1/json', 'host'],
    ['https://[::1]/json', 'host'],
    ['https://2130706433/json', 'host'],
    ['https://user:pass@good.test/json', 'host'],
    ['https://good.test:8443/json', 'port'],
    ['https://unknown.test/json', 'dns'],
    ['https://empty.test/json', 'dns'],
  ])('refuses %s as %s', async (url, code) => {
    await refused(url, code);
  });

  it('checks the address again on every redirect', async () => {
    await refused('https://good.test/to-private', 'blocked-address');
    await refused('https://good.test/to-ip', 'host');
    await refused('https://good.test/to-http', 'scheme');
  });
});

describe('guardedFetch limits', () => {
  it('follows a redirect to a public host and stops at the redirect limit', async () => {
    expect((await get('https://good.test/to-json')).status).toBe(200);
    await refused('https://good.test/loop', 'redirect');
  });

  it('refuses a body over the size limit, by header and while streaming', async () => {
    await refused('https://good.test/big', 'too-large', { maxBytes: 1_000 });
    await refused('https://good.test/chunked-big', 'too-large', { maxBytes: 1_000 });
  });

  it('refuses a content type that was not asked for', async () => {
    await refused('https://good.test/html', 'content-type');
  });

  it('gives up at the deadline', async () => {
    await refused('https://good.test/slow', 'timeout', { timeoutMs: 100 });
  });

  it('counts a lookup that hangs against the deadline', async () => {
    await refused('https://good.test/json', 'timeout', { timeoutMs: 100, resolve: () => new Promise(() => {}) });
  });

  it('reports a body cut off by the server as a network fault, and a stall as a timeout', async () => {
    await refused('https://good.test/reset', 'network');
    await refused('https://good.test/slow', 'timeout', { timeoutMs: 100 });
  });

  it('refuses a redirect whose Location is malformed', async () => {
    await refused('https://good.test/bad-location', 'redirect');
  });

  it('reports a rate limit with its wait and no body', async () => {
    expect(await get('https://good.test/limited')).toEqual({ status: 429, retryAfterS: 30, body: new Uint8Array() });
  });

  it('reads an empty Retry-After as absent, not zero', async () => {
    expect((await get('https://good.test/empty-retry')).retryAfterS).toBeUndefined();
  });

  it('keeps the path and query out of an error', async () => {
    const error = await refused('https://good.test/html?apikey=SECRET', 'content-type');
    expect(error.message).not.toContain('SECRET');
  });

  it('sends the caller headers to the same origin and drops them when a redirect leaves it', async () => {
    const headers = { 'x-api-key': 'k' };
    const sent = (r: { body: Uint8Array }) => JSON.parse(new TextDecoder().decode(r.body)) as Record<string, string>;
    expect(sent(await get('https://good.test/echo', { headers }))['x-api-key']).toBe('k');
    expect(sent(await get('https://good.test/to-other', { headers }))['x-api-key']).toBeUndefined();
  });
});
