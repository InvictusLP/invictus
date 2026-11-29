import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type ExplorersStore, registerExplorers } from './explorers.ts';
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
const TX = 'https://basescan.org/tx/{hash}';
const ADDRESS = 'https://basescan.org/address/{address}';

async function make(overrides: Partial<ExplorersStore> = {}, stepUp = true) {
  const store: ExplorersStore = {
    list: vi.fn(async () => [
      { chainNo: 1, chain: 'base', name: 'Basescan', rank: 0, txUrl: TX, addressUrl: ADDRESS, checkedAt: null },
    ]),
    set: vi.fn(async () => undefined),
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
      registerExplorers(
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

describe('explorers', () => {
  it('lists them, an unchecked one with a null checkedAt', async () => {
    const { call } = await make();
    const { items } = (await (await call('GET', '/explorers')).json()) as {
      items: { chain: string; checkedAt: unknown }[];
    };
    expect(items).toEqual([expect.objectContaining({ chain: 'base', checkedAt: null })]);
  });

  it('sets one behind its step-up, with a reason', async () => {
    const { call, store, required } = await make();
    const change = { chainNo: 1, name: 'Basescan', rank: 0, txUrl: TX, addressUrl: ADDRESS, reason: 'new host' };
    expect((await call('PUT', '/explorers', change)).status).toBe(204);
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), change);
    expect(required).toHaveBeenCalledWith('explorer.set');
  });

  it.each([
    { txUrl: 'http://basescan.org/tx/{hash}' },
    { txUrl: 'https://basescan.org/tx/' },
    { txUrl: 'https://basescan.org/{hash}/{hash}' },
    { txUrl: 'https://user:pw@basescan.org/tx/{hash}' },
    { txUrl: 'https://basescan.org/tx/{hash}#x' },
    { addressUrl: 'https://basescan.org/address/{hash}' },
    { reason: 'no' },
    { rank: -1 },
  ])('refuses %j', async (bad) => {
    const { call, store } = await make();
    const change = {
      chainNo: 1,
      name: 'Basescan',
      rank: 0,
      txUrl: TX,
      addressUrl: ADDRESS,
      reason: 'new host',
      ...bad,
    };
    expect((await call('PUT', '/explorers', change)).status).toBe(400);
    expect(store.set).not.toHaveBeenCalled();
  });

  it('changes nothing without the step-up, and answers a refused role and an unknown chain', async () => {
    const change = { chainNo: 1, name: 'Basescan', rank: 0, txUrl: TX, addressUrl: ADDRESS, reason: 'new host' };
    const guarded = await make({}, false);
    expect((await guarded.call('PUT', '/explorers', change)).status).toBe(403);
    expect(guarded.store.set).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    expect((await (await make({ set: fail('42501') })).call('PUT', '/explorers', change)).status).toBe(403);
    expect((await (await make({ set: fail('no_such_chain') })).call('PUT', '/explorers', change)).status).toBe(404);
  });
});
