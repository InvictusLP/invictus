import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type QueuesStore, registerQueues } from './queues.ts';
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

async function get(store: Partial<QueuesStore>) {
  const full: QueuesStore = { outbox: async () => [], webhooks: async () => [], ...store };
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
    modules: (instance) => registerQueues(instance, { store: full, now: () => at }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(`${base}/queues`, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

describe('queues', () => {
  it('gives the backlog with the age of the oldest, and the Redis queues as unavailable', async () => {
    const res = await get({
      outbox: async () => [{ topic: 'alerts', pending: 3, oldestAt: new Date(at.getTime() - 90_000) }],
      webhooks: async () => [{ provider: 'privy', pending: 1, oldestAt: new Date(at.getTime() + 5_000) }],
    });
    expect(await res.json()).toEqual({
      asOf: at.toISOString(),
      outbox: [{ topic: 'alerts', pending: 3, oldestAgeSeconds: 90 }],
      webhooks: [{ provider: 'privy', pending: 1, oldestAgeSeconds: 0 }],
      workerQueues: { state: 'unavailable', reason: 'the console has no access to the queue Redis' },
    });
  });

  it('lists an empty backlog as empty, not as a zero row', async () => {
    const body = (await (await get({})).json()) as { outbox: unknown[]; webhooks: unknown[] };
    expect(body.outbox).toEqual([]);
    expect(body.webhooks).toEqual([]);
  });

  it('is an error, never a zero, when the database cannot answer', async () => {
    expect((await get({ outbox: async () => Promise.reject(new Error('down')) })).status).toBe(500);
  });
});
