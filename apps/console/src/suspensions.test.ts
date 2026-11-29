import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess } from './settings.ts';
import { registerSuspensions, type SuspensionsStore } from './suspensions.ts';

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

async function make(overrides: Partial<SuspensionsStore> = {}, stepUp = true) {
  const store: SuspensionsStore = {
    list: vi.fn(async ({ limit }) =>
      [3, 2, 1].slice(0, limit).map((n) => ({
        id: `c000000${n}-0000-4000-8000-000000000000`,
        principalId: `d000000${n}-0000-4000-8000-000000000000`,
        reason: 'screening hit',
        openedAt: new Date(at.getTime() - n * 1000),
        decision: null,
        decidedAt: null,
      })),
    ),
    decide: vi.fn(async () => undefined),
    ...overrides,
  };
  const required = vi.fn();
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
      registerSuspensions(
        instance,
        {
          require: (action) => async (_request, reply) => {
            required(action);
            if (!stepUp) return reply.code(403).send();
          },
        },
        { store },
      ),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const call = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, store, required };
}

const ID = 'c0000001-0000-4000-8000-000000000000';

describe('suspensions', () => {
  it('pages with a cursor: asks for one row more to know there is a next page', async () => {
    const { call, store } = await make();
    const first = (await (await call('GET', '/suspensions?limit=2')).json()) as {
      items: { id: string }[];
      nextCursor: string | null;
    };
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(store.list).toHaveBeenCalledWith({ open: true, limit: 3, after: null });
    await call('GET', `/suspensions?limit=2&cursor=${first.nextCursor}`);
    expect(vi.mocked(store.list).mock.calls[1]?.[0].after).toMatchObject({ id: first.items[1]?.id });
    const all = (await (await call('GET', '/suspensions?limit=50')).json()) as { nextCursor: unknown };
    expect(all.nextCursor).toBeNull();
  });

  it.each(['limit=0', 'limit=101', 'open=maybe', 'cursor=!!!', 'x=1'])('refuses the query %s', async (bad) => {
    const { call, store } = await make();
    expect((await call('GET', `/suspensions?${bad}`)).status).toBe(400);
    expect(store.list).not.toHaveBeenCalled();
  });

  it('decides behind a step-up with a reason', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', `/suspensions/${ID}/decide`, { decision: 'upheld', reason: 'true match' })).status).toBe(
      204,
    );
    expect(store.decide).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      id: ID,
      decision: 'upheld',
      reason: 'true match',
    });
    expect(required).toHaveBeenCalledWith('suspension.decide');
  });

  it.each([{ decision: 'upheld' }, { decision: 'maybe', reason: 'fine here' }, { decision: 'lifted', reason: 'ok' }])(
    'refuses %j',
    async (bad) => {
      const { call, store } = await make();
      expect((await call('POST', `/suspensions/${ID}/decide`, bad)).status).toBe(400);
      expect(store.decide).not.toHaveBeenCalled();
    },
  );

  it('changes nothing without the step-up, and answers role, unknown and already decided', async () => {
    const change = { decision: 'lifted', reason: 'false positive' };
    const guarded = await make({}, false);
    expect((await guarded.call('POST', `/suspensions/${ID}/decide`, change)).status).toBe(403);
    expect(guarded.store.decide).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    for (const [code, status] of [
      ['42501', 403],
      ['not_found', 404],
      ['decided', 409],
    ] as const)
      expect(
        (await (await make({ decide: fail(code) })).call('POST', `/suspensions/${ID}/decide`, change)).status,
      ).toBe(status);
  });
});
