import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type AnalyticsStore, registerAnalytics } from './analytics.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess } from './settings.ts';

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
const operator = {
  id: 'a0000000-0000-4000-8000-000000000001',
  sessionId: 's1',
  name: 'Op',
  login: 'op@example.org',
  role: 'operator' as const,
};
const at = new Date('2026-11-09T00:00:00Z');

async function get(signups: AnalyticsStore['signups']) {
  const app = await buildServer({
    origin: ORIGIN,
    settings: () => ({ ...defaultAccess, ipAllowlist: ['127.0.0.1/32'] }),
    now: () => at,
    session: async (key) => (key.tokenHash.equals(sha256('op')) ? operator : null),
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: () => ({ require: () => async () => undefined }),
    modules: (instance) =>
      registerAnalytics(instance, { now: () => at, settings: () => ({ windowDays: 7 }), store: { signups } }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(`${base}/analytics/signups`, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

describe('analytics', () => {
  it('counts for the configured window, a day with none as a measured zero', async () => {
    const signups = vi.fn(async () => ({
      byStatus: [{ status: 'active', count: 12 }],
      perDay: [
        { day: '2026-11-08', count: 0 },
        { day: '2026-11-09', count: 3 },
      ],
    }));
    expect(await (await get(signups)).json()).toEqual({
      asOf: at.toISOString(),
      windowDays: 7,
      byStatus: [{ status: 'active', count: 12 }],
      perDay: [
        { day: '2026-11-08', count: 0 },
        { day: '2026-11-09', count: 3 },
      ],
    });
    expect(signups).toHaveBeenCalledWith(at, 7);
  });

  it('is an error, never zeros, when the database cannot answer', async () => {
    expect((await get(async () => Promise.reject(new Error('down')))).status).toBe(500);
  });
});
