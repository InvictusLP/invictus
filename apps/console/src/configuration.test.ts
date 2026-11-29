import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type ConfigurationStore, registerConfiguration } from './configuration.ts';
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

const admin = {
  id: 'a0000000-0000-4000-8000-000000000001',
  sessionId: 's1',
  name: 'Ada',
  login: 'ada@example.org',
  role: 'admin' as const,
};
const KEY = 'console.access';
const stored = { ...defaultAccess, perMinute: 60 };

async function make(overrides: Partial<ConfigurationStore> = {}, stepUp = true) {
  const store: ConfigurationStore = {
    list: async () => [
      { key: KEY, value: stored, revision: 3n, updatedAt: new Date('2026-11-09T00:00:00Z') },
      {
        key: 'api.runtime',
        value: { drainTimeoutMs: 5000 },
        revision: 1n,
        updatedAt: new Date('2026-11-09T00:00:00Z'),
      },
    ],
    history: async () => [
      {
        revision: 3n,
        value: stored,
        changedBy: admin.id,
        changedAt: new Date('2026-11-09T00:00:00Z'),
        reason: 'slower',
        rollbackOf: null,
      },
    ],
    at: async (_key, revision) => (revision === 1n ? { value: defaultAccess } : null),
    change: vi.fn(async () => 4n),
    ...overrides,
  };
  const required = vi.fn();
  const app = await buildServer({
    origin: ORIGIN,
    settings: () => ({ ...defaultAccess, ipAllowlist: ['127.0.0.1/32'] }),
    now: () => new Date('2026-11-09T12:00:00Z'),
    session: async (key) => (key.tokenHash.equals(sha256('ada')) ? admin : null),
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: () => ({ require: () => async () => undefined }),
    modules: (instance) =>
      registerConfiguration(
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
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: `${SESSION_COOKIE}=ada` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, store, required };
}

describe('configuration', () => {
  it('lists every setting, the registered ones editable, and the default of one not yet written', async () => {
    const { call } = await make({
      list: async () => [{ key: 'api.runtime', value: { drainTimeoutMs: 5000 }, revision: 1n, updatedAt: new Date() }],
    });
    const { items } = (await (await call('GET', '/settings')).json()) as {
      items: { key: string; revision: string; editable: boolean; value: unknown }[];
    };
    expect(items.map((item) => [item.key, item.editable, item.revision])).toEqual([
      ['api.runtime', false, '1'],
      [KEY, true, '0'],
      ['console.analytics', true, '0'],
      ['console.deliveries', true, '0'],
      ['console.health', true, '0'],
      ['console.operations', true, '0'],
    ]);
    expect(items.find((item) => item.key === KEY)?.value).toEqual(defaultAccess);
  });

  it('shows the history of a setting', async () => {
    const { call } = await make();
    const { items } = (await (await call('GET', `/settings/${KEY}/history`)).json()) as {
      items: { revision: string; reason: string }[];
    };
    expect(items).toEqual([expect.objectContaining({ revision: '3', reason: 'slower', rollbackOf: null })]);
  });

  it('previews a value: whether it passes its schema and what it would change, writing nothing', async () => {
    const { call, store } = await make();
    const good = await (await call('POST', `/settings/${KEY}/check`, { value: { ...stored, perMinute: 90 } })).json();
    expect(good).toMatchObject({ valid: true, revision: '3', changes: [{ path: 'perMinute', before: 60, after: 90 }] });
    const bad = (await (
      await call('POST', `/settings/${KEY}/check`, { value: { ...stored, perMinute: 0 } })
    ).json()) as { valid: boolean; issues: unknown[] };
    expect(bad.valid).toBe(false);
    expect(bad.issues.length).toBeGreaterThan(0);
    expect(store.change).not.toHaveBeenCalled();
    expect((await call('POST', '/settings/api.runtime/check', { value: {} })).status).toBe(422);
  });

  it('changes a valid value from the revision read, behind a step-up', async () => {
    const { call, store, required } = await make();
    const response = await call('PUT', `/settings/${KEY}`, {
      value: { ...stored, perMinute: 90 },
      revision: '3',
      reason: 'busier',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revision: '4' });
    expect(required).toHaveBeenCalledWith('setting.change');
    expect(store.change).toHaveBeenCalledWith(expect.objectContaining({ actorId: admin.id }), {
      key: KEY,
      value: { ...stored, perMinute: 90 },
      expected: 3n,
      reason: 'busier',
    });
  });

  it('refuses a value outside its schema, an unregistered setting, a missing reason, and a change without the step-up', async () => {
    const { call, store } = await make();
    const invalid = await call('PUT', `/settings/${KEY}`, {
      value: { ...stored, sessionIdleMs: 1 },
      revision: '3',
      reason: 'x',
    });
    expect(invalid.status).toBe(422);
    expect((await call('PUT', '/settings/api.runtime', { value: {}, revision: '1', reason: 'x' })).status).toBe(422);
    expect((await call('PUT', `/settings/${KEY}`, { value: stored, revision: '3' })).status).toBe(400);
    expect(store.change).not.toHaveBeenCalled();
    const guarded = await make({}, false);
    expect((await guarded.call('PUT', `/settings/${KEY}`, { value: stored, revision: '3', reason: 'x' })).status).toBe(
      403,
    );
    expect(guarded.store.change).not.toHaveBeenCalled();
  });

  it('answers a change made meanwhile with a conflict, and a refused role with 403', async () => {
    const stale = await make({
      change: async () => {
        throw Object.assign(new Error('stale'), { code: 'stale' });
      },
    });
    expect((await stale.call('PUT', `/settings/${KEY}`, { value: stored, revision: '2', reason: 'x' })).status).toBe(
      409,
    );
    const denied = await make({
      change: async () => {
        throw Object.assign(new Error('role'), { code: '42501' });
      },
    });
    expect((await denied.call('PUT', `/settings/${KEY}`, { value: stored, revision: '3', reason: 'x' })).status).toBe(
      403,
    );
  });

  it('rolls back to a recorded revision as a new change, refusing one that is unknown or no longer valid', async () => {
    const { call, store, required } = await make();
    const done = await call('POST', `/settings/${KEY}/rollback`, { toRevision: '1', revision: '3', reason: 'undo' });
    expect(done.status).toBe(200);
    expect(required).toHaveBeenCalledWith('setting.rollback');
    expect(store.change).toHaveBeenCalledWith(expect.anything(), {
      key: KEY,
      value: defaultAccess,
      expected: 3n,
      reason: 'undo',
      rollbackOf: 1n,
    });
    expect(
      (await call('POST', `/settings/${KEY}/rollback`, { toRevision: '9', revision: '3', reason: 'undo' })).status,
    ).toBe(404);
    const old = await make({ at: async () => ({ value: { sessionIdleMs: 1 } }) });
    expect(
      (await old.call('POST', `/settings/${KEY}/rollback`, { toRevision: '1', revision: '3', reason: 'undo' })).status,
    ).toBe(422);
  });
});
