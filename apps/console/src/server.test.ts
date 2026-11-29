import type { ConsoleMaintainer } from '@invictus/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { type AccessSettings, defaultAccess } from './settings.ts';

const ORIGIN = 'https://admin.example.org';
const alice: ConsoleMaintainer = {
  id: 'm1',
  sessionId: 's1',
  name: 'Alice',
  login: 'alice@example.org',
  role: 'operator',
};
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

const make = async (
  overrides: Partial<Parameters<typeof buildServer>[0]> = {},
  access: Partial<AccessSettings> = {},
) => {
  const app = await buildServer({
    origin: ORIGIN,
    settings: () => ({ ...defaultAccess, ipAllowlist: ['127.0.0.1/32'], ...access }),
    now: () => new Date('2026-11-09T12:00:00Z'),
    session: async (key) => (key.tokenHash.equals(sha256('good')) ? alice : null),
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: () => ({ require: () => async () => undefined }),
    ...overrides,
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const call = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    fetch(base + path, { redirect: 'manual', ...init, headers: { cookie: `${SESSION_COOKIE}=good`, ...init.headers } });
  return { app, call, base };
};

describe('the console listener', () => {
  it('serves an open maintainer session, never cached or indexed', async () => {
    const response = await (await make()).call('/me');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'Alice', login: 'alice@example.org', role: 'operator' });
    expect(response.headers.get('x-robots-tag')).toContain('noindex');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses a request with no console session, whatever else it carries', async () => {
    const { base } = await make();
    for (const headers of [
      {},
      { cookie: 'session=abc', authorization: 'Bearer abc' },
      { cookie: `${SESSION_COOKIE}=forged` },
    ]) {
      expect((await fetch(`${base}/me`, { headers })).status).toBe(401);
    }
  });

  it('refuses when the session cannot be checked', async () => {
    const { call } = await make({
      session: async () => {
        throw new Error('db down');
      },
    });
    expect((await call('/me')).status).toBe(503);
  });

  it('binds a session to the device it was opened from', async () => {
    const session = vi.fn(async () => alice);
    const { call } = await make({ session });
    await call('/me', { headers: { 'user-agent': 'Probe/1' } });
    expect(session).toHaveBeenCalledWith(
      { tokenHash: sha256('good'), deviceHash: sha256('Probe/1') },
      expect.objectContaining({ idleMs: defaultAccess.sessionIdleMs, absoluteMs: defaultAccess.sessionAbsoluteMs }),
    );
  });

  it('refuses an address outside the allowlist and a change from another origin', async () => {
    expect((await (await make({}, { ipAllowlist: ['203.0.113.0/24'] })).call('/me')).status).toBe(403);
    expect((await (await make({}, { ipAllowlist: [] })).call('/me')).status).toBe(403);
    const { call } = await make();
    expect((await call('/sign-out', { method: 'POST' })).status).toBe(403);
    expect((await call('/sign-out', { method: 'POST', headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('/sign-out', { method: 'POST', headers: { origin: ORIGIN } })).status).toBe(204);
  });

  it('ends the session on sign-out', async () => {
    const endSession = vi.fn(async () => true);
    const { call } = await make({ endSession });
    await call('/sign-out', { method: 'POST', headers: { origin: ORIGIN } });
    expect(endSession).toHaveBeenCalledWith('s1', new Date('2026-11-09T12:00:00Z'));
  });

  it('limits an address to its rate', async () => {
    const { call } = await make({}, { perMinute: 3 });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await call('/me')).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });

  it('answers the probes on loopback without a session, and is not ready while the database is down', async () => {
    const { call } = await make({ ping: async () => false });
    expect((await fetch((await make()).base + '/livez')).status).toBe(200);
    expect((await call('/readyz')).status).toBe(503);
  });
});
