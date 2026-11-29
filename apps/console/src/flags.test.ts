import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type FlagsStore, registerFlags } from './flags.ts';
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

async function make(overrides: Partial<FlagsStore> = {}, stepUp = true) {
  const store: FlagsStore = {
    list: async () => [
      { deploymentId: 1, slug: 'base', chainNo: 1, action: 'swap', enabled: true, cycleRef: 'cycle-7', setAt: at },
      { deploymentId: 1, slug: 'base', chainNo: 1, action: 'deposit', enabled: false, cycleRef: 'cycle-7', setAt: at },
      { deploymentId: 2, slug: 'main', chainNo: 2, action: null, enabled: null, cycleRef: null, setAt: null },
    ],
    set: vi.fn(async () => undefined),
    stopAll: vi.fn(async () => 3),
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
      registerFlags(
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

describe('feature flags', () => {
  it('lists every deployment with every action, an action with no flag as off', async () => {
    const { call } = await make();
    const { items } = (await (await call('GET', '/flags')).json()) as {
      items: { deploymentId: number; actions: { action: string; enabled: boolean; cycleRef: string | null }[] }[];
    };
    expect(items.map((item) => item.deploymentId)).toEqual([1, 2]);
    const base = items[0]?.actions ?? [];
    expect(base.find((entry) => entry.action === 'swap')).toMatchObject({ enabled: true, cycleRef: 'cycle-7' });
    expect(base.find((entry) => entry.action === 'deposit')?.enabled).toBe(false);
    expect(base.find((entry) => entry.action === 'rebalance')).toMatchObject({ enabled: false, cycleRef: null });
    expect((items[1]?.actions ?? []).every((entry) => !entry.enabled)).toBe(true);
  });

  it('turns an action on with its cycle and off, each behind a step-up', async () => {
    const { call, store, required } = await make();
    expect((await call('PUT', '/flags/1/swap', { enabled: true, cycleRef: 'cycle-9' })).status).toBe(204);
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      deploymentId: 1,
      action: 'swap',
      enabled: true,
      cycleRef: 'cycle-9',
    });
    expect((await call('PUT', '/flags/1/swap', { enabled: false })).status).toBe(204);
    expect(store.set).toHaveBeenLastCalledWith(expect.anything(), { deploymentId: 1, action: 'swap', enabled: false });
    expect(required).toHaveBeenCalledWith('flag.set');
  });

  it('refuses turning on without a cycle, an unknown action, a bad id and a body it does not know', async () => {
    const { call, store } = await make();
    expect((await call('PUT', '/flags/1/swap', { enabled: true })).status).toBe(400);
    expect((await call('PUT', '/flags/1/teleport', { enabled: false })).status).toBe(400);
    expect((await call('PUT', '/flags/x/swap', { enabled: false })).status).toBe(400);
    expect((await call('PUT', '/flags/1/swap', { enabled: false, extra: 1 })).status).toBe(400);
    expect(store.set).not.toHaveBeenCalled();
  });

  it('stops every action at once, behind a step-up', async () => {
    const { call, store, required } = await make();
    expect(await (await call('POST', '/flags/stop', {})).json()).toEqual({ stopped: 3 });
    expect(required).toHaveBeenCalledWith('flag.stop');
    expect(store.stopAll).toHaveBeenCalledTimes(1);
  });

  it('changes nothing without the step-up, and answers a refused role and an unknown deployment', async () => {
    const guarded = await make({}, false);
    expect((await guarded.call('PUT', '/flags/1/swap', { enabled: false })).status).toBe(403);
    expect((await guarded.call('POST', '/flags/stop', {})).status).toBe(403);
    expect(guarded.store.set).not.toHaveBeenCalled();
    expect(guarded.store.stopAll).not.toHaveBeenCalled();
    const denied = await make({ set: async () => Promise.reject(Object.assign(new Error('role'), { code: '42501' })) });
    expect((await denied.call('PUT', '/flags/1/swap', { enabled: false })).status).toBe(403);
    const missing = await make({ set: async () => Promise.reject(Object.assign(new Error('fk'), { code: '23503' })) });
    expect((await missing.call('PUT', '/flags/99/swap', { enabled: false })).status).toBe(404);
  });
});
