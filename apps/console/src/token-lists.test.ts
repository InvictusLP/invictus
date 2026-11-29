import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess } from './settings.ts';
import { registerTokenLists, type TokenListsStore } from './token-lists.ts';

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

async function make(overrides: Partial<TokenListsStore> = {}, stepUp = true) {
  const store: TokenListsStore = {
    list: vi.fn(async () => [
      { tokenId: 7, chainNo: 1, address: 'cd'.repeat(20), symbol: 'USDC', name: 'USD Coin', addedAt: at },
    ]),
    add: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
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
      registerTokenLists(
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

describe('token lists', () => {
  it('lists the verified list, a token without an address (the native coin) as null', async () => {
    const { call } = await make({
      list: async () => [{ tokenId: 1, chainNo: 1, address: null, symbol: 'ETH', name: 'Ether', addedAt: at }],
    });
    const { items } = (await (await call('GET', '/token-lists/verified')).json()) as { items: { address: unknown }[] };
    expect(items[0]?.address).toBeNull();
    expect((await call('GET', '/token-lists/other')).status).toBe(404);
  });

  it('adds and removes behind their own step-up, with a reason', async () => {
    const { call, store, required } = await make();
    const change = { tokenId: 7, reason: 'canonical USDC' };
    expect((await call('POST', '/token-lists/verified/add', change)).status).toBe(204);
    expect((await call('POST', '/token-lists/verified/remove', change)).status).toBe(204);
    expect(store.add).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      list: 'verified',
      ...change,
    });
    expect(required.mock.calls.map(([action]) => action)).toEqual(['token-list.add', 'token-list.remove']);
  });

  it.each([
    { tokenId: 7 },
    { tokenId: 0, reason: 'fine here' },
    { tokenId: 7, reason: 'ok' },
    { tokenId: '7', reason: 'fine here' },
  ])('refuses %j', async (bad) => {
    const { call, store } = await make();
    expect((await call('POST', '/token-lists/verified/add', bad)).status).toBe(400);
    expect(store.add).not.toHaveBeenCalled();
  });

  it('changes nothing without the step-up, and answers a refused role and an unknown token', async () => {
    const change = { tokenId: 7, reason: 'fine here' };
    const guarded = await make({}, false);
    expect((await guarded.call('POST', '/token-lists/verified/add', change)).status).toBe(403);
    expect(guarded.store.add).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    expect((await (await make({ add: fail('42501') })).call('POST', '/token-lists/verified/add', change)).status).toBe(
      403,
    );
    expect(
      (await (await make({ add: fail('no_such_token') })).call('POST', '/token-lists/verified/add', change)).status,
    ).toBe(404);
    expect(
      (await (await make({ remove: fail('not_listed') })).call('POST', '/token-lists/verified/remove', change)).status,
    ).toBe(404);
  });
});
