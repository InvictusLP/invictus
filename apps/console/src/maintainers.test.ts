import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type MaintainersStore, registerMaintainers } from './maintainers.ts';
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
const TARGET = 'b0000000-0000-4000-8000-000000000002';

async function make(overrides: Partial<MaintainersStore> = {}, stepUp = true) {
  const store: MaintainersStore = {
    list: async () => [
      { id: admin.id, name: 'Ada', login: admin.login, role: 'admin', passkeys: 1, sessions: 2, removedAt: null },
    ],
    invite: vi.fn(async () => TARGET),
    changeRole: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    ...overrides,
  };
  const required = vi.fn();
  const now = () => new Date('2026-11-09T12:00:00Z');
  const app = await buildServer({
    origin: ORIGIN,
    settings: () => ({ ...defaultAccess, ipAllowlist: ['127.0.0.1/32'] }),
    now,
    session: async (key) => (key.tokenHash.equals(sha256('ada')) ? admin : null),
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: () => ({ require: () => async () => undefined }),
    modules: (instance) =>
      registerMaintainers(
        instance,
        {
          require: (action) => async (_request, reply) => {
            required(action);
            if (!stepUp) return reply.code(403).send();
          },
        },
        { store, now },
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

describe('maintainers module', () => {
  it('lists maintainers with what each holds', async () => {
    const { call } = await make();
    expect(await (await call('GET', '/maintainers')).json()).toEqual({
      items: [
        { id: admin.id, name: 'Ada', login: admin.login, role: 'admin', passkeys: 1, sessions: 2, removedAt: null },
      ],
    });
  });

  it('invites with a code shown once, stored only by hash, and expiring in seven days', async () => {
    const { call, store, required } = await make();
    const response = await call('POST', '/maintainers', { login: 'New@Example.org', name: 'New', role: 'operator' });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string; code: string; expiresAt: string };
    expect(body).toMatchObject({ id: TARGET, expiresAt: '2026-11-16T12:00:00.000Z' });
    expect(required).toHaveBeenCalledWith('maintainer.invite');
    expect(store.invite).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: admin.id }),
      expect.objectContaining({ login: 'new@example.org', role: 'operator', tokenHash: sha256(body.code) }),
    );
  });

  it('changes a role and removes a maintainer, each behind its own step-up', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', `/maintainers/${TARGET}/role`, { role: 'viewer' })).status).toBe(204);
    expect(store.changeRole).toHaveBeenCalledWith(expect.objectContaining({ actorId: admin.id }), TARGET, 'viewer');
    expect((await call('POST', `/maintainers/${TARGET}/remove`, {})).status).toBe(204);
    expect(store.remove).toHaveBeenCalledWith(expect.objectContaining({ actorId: admin.id }), TARGET, expect.any(Date));
    expect(required.mock.calls).toEqual([['maintainer.role'], ['maintainer.remove']]);
  });

  it('changes nothing without the step-up', async () => {
    const { call, store } = await make({}, false);
    expect((await call('POST', '/maintainers', { login: 'a@example.org', name: 'A', role: 'viewer' })).status).toBe(
      403,
    );
    expect((await call('POST', `/maintainers/${TARGET}/role`, { role: 'admin' })).status).toBe(403);
    expect((await call('POST', `/maintainers/${TARGET}/remove`, {})).status).toBe(403);
    expect(store.invite).not.toHaveBeenCalled();
    expect(store.changeRole).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('answers a store refusal with its own status', async () => {
    const refuse = (code: string) => async () => {
      throw Object.assign(new Error(code), { code });
    };
    const { call } = await make({
      invite: refuse('exists'),
      changeRole: refuse('last_admin'),
      remove: refuse('42501'),
    });
    expect((await call('POST', '/maintainers', { login: 'a@example.org', name: 'A', role: 'viewer' })).status).toBe(
      409,
    );
    expect((await call('POST', `/maintainers/${TARGET}/role`, { role: 'viewer' })).status).toBe(409);
    expect((await call('POST', `/maintainers/${TARGET}/remove`, {})).status).toBe(403);
  });

  it('refuses a body it does not know and an id that is not one', async () => {
    const { call } = await make();
    expect((await call('POST', '/maintainers', { login: 'a@example.org', name: 'A', role: 'owner' })).status).toBe(400);
    expect(
      (await call('POST', '/maintainers', { login: 'a@example.org', name: 'A', role: 'viewer', extra: 1 })).status,
    ).toBe(400);
    expect((await call('POST', '/maintainers/not-an-id/role', { role: 'viewer' })).status).toBe(400);
  });
});
