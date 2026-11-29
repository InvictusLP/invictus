import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess } from './settings.ts';
import { registerTraders, type TradersStore } from './traders.ts';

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

async function make(overrides: Partial<TradersStore> = {}, stepUp = true) {
  const store: TradersStore = {
    list: vi.fn(async ({ limit }) =>
      [3, 2, 1].slice(0, limit).map((n) => ({
        principalId: `c000000${n}-0000-4000-8000-000000000000`,
        alias: `trader_${n}`,
        status: 'listed' as const,
        statusReason: null,
        copyable: true,
        listedAt: new Date(at.getTime() - n * 1000),
      })),
    ),
    setStatus: vi.fn(async () => undefined),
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
      registerTraders(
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

describe('traders', () => {
  it('pages with a cursor and passes the status filter on', async () => {
    const { call, store } = await make();
    const first = (await (await call('GET', '/traders?limit=2&status=listed')).json()) as {
      items: { alias: string }[];
      nextCursor: string | null;
    };
    expect(first.items.map((item) => item.alias)).toEqual(['trader_3', 'trader_2']);
    expect(store.list).toHaveBeenCalledWith({ status: 'listed', limit: 3, after: null });
    await call('GET', `/traders?limit=2&cursor=${first.nextCursor}`);
    expect(vi.mocked(store.list).mock.calls[1]?.[0].after).toMatchObject({
      principalId: 'c0000002-0000-4000-8000-000000000000',
    });
  });

  it.each(['limit=0', 'status=hidden', 'cursor=!!!', 'x=1'])('refuses the query %s', async (bad) => {
    const { call, store } = await make();
    expect((await call('GET', `/traders?${bad}`)).status).toBe(400);
    expect(store.list).not.toHaveBeenCalled();
  });

  it('changes a status behind a step-up with a reason', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', `/traders/${ID}/status`, { status: 'paused', reason: 'under review' })).status).toBe(
      204,
    );
    expect(store.setStatus).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      principalId: ID,
      status: 'paused',
      reason: 'under review',
    });
    expect(required).toHaveBeenCalledWith('trader.status');
  });

  it.each([{ status: 'paused' }, { status: 'gone', reason: 'fine here' }, { status: 'paused', reason: 'ok' }])(
    'refuses %j',
    async (bad) => {
      const { call, store } = await make();
      expect((await call('POST', `/traders/${ID}/status`, bad)).status).toBe(400);
      expect(store.setStatus).not.toHaveBeenCalled();
    },
  );

  it('changes nothing without the step-up, and answers role, unknown and unchanged', async () => {
    const change = { status: 'listed', reason: 'appeal upheld' };
    const guarded = await make({}, false);
    expect((await guarded.call('POST', `/traders/${ID}/status`, change)).status).toBe(403);
    expect(guarded.store.setStatus).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    for (const [code, status] of [
      ['42501', 403],
      ['not_found', 404],
      ['unchanged', 409],
    ] as const)
      expect((await (await make({ setStatus: fail(code) })).call('POST', `/traders/${ID}/status`, change)).status).toBe(
        status,
      );
  });
});
