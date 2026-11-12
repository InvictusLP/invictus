import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess } from './settings.ts';
import { registerShares, type SharesStore } from './shares.ts';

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

async function make(overrides: Partial<SharesStore> = {}, stepUp = true) {
  const store: SharesStore = {
    list: vi.fn(async ({ limit }) =>
      [3, 2, 1].slice(0, limit).map((n) => ({
        id: `c000000${n}-0000-4000-8000-000000000000`,
        publicId: `share-0${n}-abcdef`,
        kind: 'position' as const,
        createdAt: new Date(at.getTime() - n * 1000),
        revokedAt: null,
      })),
    ),
    revoke: vi.fn(async () => undefined),
    ...overrides,
  };
  const required = vi.fn();
  const app = await buildServer({
    origin: ORIGIN,
    settings: () => defaultAccess,
    now: () => at,
    session: async (key) => (key.tokenHash.equals(sha256('op')) ? operator : null),
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: () => ({ require: () => async () => undefined }),
    modules: (instance) =>
      registerShares(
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

const ID = 'share-01-abcdef';

describe('shares', () => {
  it('pages with a cursor, shows the public id and no card or owner, and filters to live by default', async () => {
    const { call, store } = await make();
    const first = (await (await call('GET', '/shares?limit=2')).json()) as {
      items: Record<string, unknown>[];
      nextCursor: string | null;
    };
    expect(first.items.map((item) => item.id)).toEqual(['share-03-abcdef', 'share-02-abcdef']);
    expect(Object.keys(first.items[0] ?? {}).sort()).toEqual(['createdAt', 'id', 'kind', 'revokedAt']);
    expect(store.list).toHaveBeenCalledWith({ live: true, limit: 3, after: null });
    await call('GET', `/shares?limit=2&live=false&cursor=${first.nextCursor}`);
    expect(vi.mocked(store.list).mock.calls[1]?.[0]).toMatchObject({
      live: false,
      after: { id: 'c0000002-0000-4000-8000-000000000000' },
    });
  });

  it.each(['limit=0', 'live=maybe', 'cursor=!!!', 'x=1'])('refuses the query %s', async (bad) => {
    const { call, store } = await make();
    expect((await call('GET', `/shares?${bad}`)).status).toBe(400);
    expect(store.list).not.toHaveBeenCalled();
  });

  it('revokes behind a step-up with a reason', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', `/shares/${ID}/revoke`, { reason: 'shows a name' })).status).toBe(204);
    expect(store.revoke).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      publicId: ID,
      reason: 'shows a name',
    });
    expect(required).toHaveBeenCalledWith('share.revoke');
  });

  it.each([{}, { reason: 'ok' }, { reason: 'fine here', extra: 1 }])('refuses %j', async (bad) => {
    const { call, store } = await make();
    expect((await call('POST', `/shares/${ID}/revoke`, bad)).status).toBe(400);
    expect(store.revoke).not.toHaveBeenCalled();
  });

  it('changes nothing without the step-up, and answers role, unknown and already revoked', async () => {
    const change = { reason: 'shows a name' };
    const guarded = await make({}, false);
    expect((await guarded.call('POST', `/shares/${ID}/revoke`, change)).status).toBe(403);
    expect(guarded.store.revoke).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    for (const [code, status] of [
      ['42501', 403],
      ['not_found', 404],
      ['revoked', 409],
    ] as const)
      expect((await (await make({ revoke: fail(code) })).call('POST', `/shares/${ID}/revoke`, change)).status).toBe(
        status,
      );
  });
});
