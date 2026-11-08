import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './server.ts';

const alice = { id: 'm1', name: 'Alice', login: 'alice@example.org' };
const quiet = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: () => quiet,
  level: 'info',
  silent: vi.fn(),
} as never;

const open: Awaited<ReturnType<typeof buildServer>>[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((app) => app.close()));
});

/** A listener on a real socket: the peer's address and port are the connection's own, as in production. */
const make = async (overrides: Partial<Parameters<typeof buildServer>[0]> = {}) => {
  const app = await buildServer({
    whois: async () => ({ login: alice.login }),
    findMaintainer: async (login) => (login === alice.login ? alice : null),
    ping: async () => true,
    log: quiet,
    ...overrides,
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, get: (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers }) };
};

describe('the console listener', () => {
  it('serves a listed maintainer on the private network', async () => {
    const response = await (await make()).get('/me');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'Alice' });
  });

  it('refuses an address the private network does not know', async () => {
    expect((await (await make({ whois: async () => null })).get('/me')).status).toBe(403);
  });

  it('refuses a user of the private network who is not a maintainer', async () => {
    const { get } = await make({ whois: async () => ({ login: 'bob@example.org' }) });
    expect((await get('/me')).status).toBe(403);
  });

  it('refuses a user session: a cookie and a forwarded address open nothing', async () => {
    const { get } = await make({ whois: async () => null });
    const response = await get('/me', {
      cookie: 'session=abc',
      authorization: 'Bearer abc',
      'x-forwarded-for': '100.64.0.7',
    });
    expect(response.status).toBe(403);
  });

  it('asks the private network about the connection address, not a header', async () => {
    const whois = vi.fn(async () => null);
    await (await make({ whois })).get('/me', { 'x-forwarded-for': '100.64.0.9' });
    expect(whois).toHaveBeenCalledWith('127.0.0.1', expect.any(Number));
  });

  it('refuses when the private network cannot be asked', async () => {
    const { get } = await make({
      whois: async () => {
        throw new Error('socket gone');
      },
    });
    expect((await get('/me')).status).toBe(503);
  });

  it('refuses when the maintainer list cannot be read', async () => {
    const { get } = await make({
      findMaintainer: async () => {
        throw new Error('db down');
      },
    });
    expect((await get('/me')).status).toBe(503);
  });

  it('answers the probes on loopback, and refuses them from any other address', async () => {
    const { app, get } = await make({ whois: async () => null });
    expect((await get('/livez')).status).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/livez', remoteAddress: '100.64.0.7' })).statusCode).toBe(403);
  });

  it('is not ready while the database does not answer', async () => {
    const { get } = await make({ ping: async () => false });
    expect((await get('/readyz')).status).toBe(503);
  });
});
