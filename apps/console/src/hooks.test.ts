import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type HooksStore, registerHooks } from './hooks.ts';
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

async function make(overrides: Partial<HooksStore> = {}, stepUp = true) {
  const store: HooksStore = {
    list: vi.fn(async () => [
      {
        id: 4,
        deployment: 'base',
        chainNo: 1,
        address: 'ab'.repeat(20),
        permissions: 3,
        returnsDelta: false,
        review: 'unchecked' as const,
        note: null,
        reviewedAt: null,
      },
    ]),
    review: vi.fn(async () => undefined),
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
      registerHooks(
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

describe('hook review', () => {
  it('lists hooks with a 0x address, and passes the state filter on', async () => {
    const { call, store } = await make();
    const { items } = (await (await call('GET', '/hooks?review=unchecked')).json()) as {
      items: { address: string; review: string }[];
    };
    expect(items[0]).toMatchObject({ address: `0x${'ab'.repeat(20)}`, review: 'unchecked' });
    expect(store.list).toHaveBeenCalledWith('unchecked', 200);
    expect((await call('GET', '/hooks?review=maybe')).status).toBe(400);
  });

  it('reviews behind a step-up, with a reason', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', '/hooks/4/review', { review: 'blocked', reason: 'returns a delta' })).status).toBe(204);
    expect(store.review).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      hookId: 4,
      review: 'blocked',
      reason: 'returns a delta',
    });
    expect(required).toHaveBeenCalledWith('hook.review');
  });

  it.each([
    { review: 'unchecked', reason: 'resetting' },
    { review: 'allowed' },
    { review: 'allowed', reason: 'ok' },
    { review: 'allowed', reason: 'fine here', extra: 1 },
  ])('refuses %j', async (bad) => {
    const { call, store } = await make();
    expect((await call('POST', '/hooks/4/review', bad)).status).toBe(400);
    expect((await call('POST', '/hooks/x/review', { review: 'blocked', reason: 'fine here' })).status).toBe(400);
    expect(store.review).not.toHaveBeenCalled();
  });

  it('changes nothing without the step-up, and answers a refused role and an unknown hook', async () => {
    const guarded = await make({}, false);
    expect((await guarded.call('POST', '/hooks/4/review', { review: 'blocked', reason: 'fine here' })).status).toBe(
      403,
    );
    expect(guarded.store.review).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    const denied = await make({ review: fail('42501') });
    expect((await denied.call('POST', '/hooks/4/review', { review: 'allowed', reason: 'fine here' })).status).toBe(403);
    const gone = await make({ review: fail('not_found') });
    expect((await gone.call('POST', '/hooks/9/review', { review: 'blocked', reason: 'fine here' })).status).toBe(404);
  });
});
