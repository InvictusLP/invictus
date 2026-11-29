import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type DeliveriesStore, registerDeliveries } from './deliveries.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess, defaultDeliveries } from './settings.ts';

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

async function get(
  backlog: DeliveriesStore['backlog'],
  telegramLinks: DeliveriesStore['telegramLinks'] = async () => 0,
) {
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
      registerDeliveries(instance, {
        now: () => at,
        settings: () => defaultDeliveries,
        store: { backlog, telegramLinks },
      }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(`${base}/deliveries`, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

describe('deliveries', () => {
  it('gives pending with the age of the oldest and the failures by reason', async () => {
    const backlog = vi.fn(async () => [
      {
        channel: 'telegram',
        pending: 4,
        oldestPendingAt: new Date(at.getTime() - 120_000),
        failed: [{ reason: 'bot blocked', count: 3 }],
      },
      { channel: 'email', pending: 0, oldestPendingAt: null, failed: [] },
    ]);
    expect(await (await get(backlog, async () => 7)).json()).toEqual({
      asOf: at.toISOString(),
      windowHours: 24,
      channels: [
        {
          channel: 'telegram',
          pending: 4,
          oldestPendingAgeSeconds: 120,
          failed: [{ reason: 'bot blocked', count: 3 }],
        },
        { channel: 'email', pending: 0, oldestPendingAgeSeconds: null, failed: [] },
      ],
      telegram: { linkedChats: 7 },
    });
    expect(backlog).toHaveBeenCalledWith(20, new Date(at.getTime() - 24 * 3_600_000));
  });

  it('lists no channel when nothing waits or failed', async () => {
    expect(((await (await get(async () => [])).json()) as { channels: unknown[] }).channels).toEqual([]);
  });

  it('gives the linked chats as a count only', async () => {
    const body = (await (
      await get(
        async () => [],
        async () => 0,
      )
    ).json()) as Record<string, unknown>;
    expect(body.telegram).toEqual({ linkedChats: 0 });
    expect(Object.keys(body.telegram as object)).toEqual(['linkedChats']);
  });

  it('is an error, never zeros, when the database cannot answer', async () => {
    expect((await get(async () => Promise.reject(new Error('down')))).status).toBe(500);
    expect(
      (
        await get(
          async () => [],
          async () => Promise.reject(new Error('down')),
        )
      ).status,
    ).toBe(500);
  });
});
