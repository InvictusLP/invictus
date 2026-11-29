import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { registerOverview } from './overview.ts';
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
const REASON = 'a recorded reason';

async function get(counts: () => Promise<unknown>) {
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
    modules: (instance) => registerOverview(instance, { now: () => at, store: { counts: counts as never } }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(`${base}/overview`, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

describe('overview', () => {
  it('gives the counts with the time they were read at', async () => {
    const counts = { openSuspensions: 2, uncheckedHooks: 0, activeInvitations: 5, activeBans: 1, activeBanners: 0 };
    const seen = vi.fn(async () => counts);
    const res = await get(seen);
    expect(await res.json()).toEqual({ asOf: at.toISOString(), ...counts });
    expect(seen).toHaveBeenCalledWith(at);
  });

  it('is an error, never a zero, when the database cannot answer', async () => {
    const res = await get(async () => Promise.reject(new Error('down')));
    expect(res.status).toBe(500);
  });
});
