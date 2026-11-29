import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type AccessStore, registerAccess } from './access.ts';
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

async function make(overrides: Partial<AccessStore> = {}, stepUp = true) {
  const store: AccessStore = {
    invitations: async () => [
      { id: 'ab'.repeat(32), createdBy: operator.id, expiresAt: at, usedAt: null, revokedAt: null },
    ],
    invite: vi.fn(async () => 'cd'.repeat(32)),
    revokeInvitation: vi.fn(async () => undefined),
    rules: async () => [
      {
        id: 'b0000000-0000-4000-8000-000000000002',
        effect: 'ban',
        subjectKind: 'identity',
        subject: 'did:privy:x',
        reason: 'abuse',
        createdBy: operator.id,
        createdAt: at,
        revokedAt: null,
      },
    ],
    addRule: vi.fn(async () => 'b0000000-0000-4000-8000-000000000003'),
    revokeRule: vi.fn(async () => undefined),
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
      registerAccess(
        instance,
        {
          require: (action) => async (_request, reply) => {
            required(action);
            if (!stepUp) return reply.code(403).send();
          },
        },
        { store, now: () => at },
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

describe('invitations', () => {
  it('lists them without any code', async () => {
    const { call } = await make();
    const { items } = (await (await call('GET', '/access/invitations')).json()) as { items: Record<string, unknown>[] };
    expect(items).toEqual([{ id: 'ab'.repeat(32), expiresAt: at.toISOString(), usedAt: null, revokedAt: null }]);
  });

  it('makes one: the code is shown once and only its hash reaches the store, behind a step-up', async () => {
    const { call, store, required } = await make();
    const res = await call('POST', '/access/invitations', { days: 3, reason: REASON });
    expect(res.status).toBe(201);
    const made = (await res.json()) as { id: string; code: string; expiresAt: string };
    expect(made.expiresAt).toBe(new Date(at.getTime() + 3 * 86_400_000).toISOString());
    const given = vi.mocked(store.invite).mock.calls[0]?.[1];
    expect(given?.codeHash).toEqual(sha256(made.code));
    expect(JSON.stringify(given)).not.toContain(made.code);
    expect(required).toHaveBeenCalledWith('invitation.create');
  });

  it('refuses no reason, too many days and an unknown field; revokes by a hash id with a reason', async () => {
    const { call, store } = await make();
    for (const bad of [{}, { reason: 'ab' }, { days: 31, reason: REASON }, { reason: REASON, x: 1 }])
      expect((await call('POST', '/access/invitations', bad)).status).toBe(400);
    expect(store.invite).not.toHaveBeenCalled();
    expect((await call('POST', `/access/invitations/${'ab'.repeat(32)}/revoke`, { reason: REASON })).status).toBe(204);
    expect(store.revokeInvitation).toHaveBeenCalledWith(expect.anything(), 'ab'.repeat(32), REASON);
    expect((await call('POST', '/access/invitations/nothex/revoke', { reason: REASON })).status).toBe(400);
  });
});

describe('access rules', () => {
  it('lists them', async () => {
    const { call } = await make();
    const { items } = (await (await call('GET', '/access/rules')).json()) as { items: { subject: string }[] };
    expect(items.map((item) => item.subject)).toEqual(['did:privy:x']);
  });

  it('writes an address as the sign-in reads it: EVM lowercase, Solana as given', async () => {
    const { call, store, required } = await make();
    const evm = `0x${'AB'.repeat(20)}`;
    const sol = '11111111111111111111111111111112';
    expect(
      (await call('POST', '/access/rules', { effect: 'ban', subjectKind: 'address', subject: evm, reason: REASON }))
        .status,
    ).toBe(201);
    expect(
      (await call('POST', '/access/rules', { effect: 'allow', subjectKind: 'address', subject: sol, reason: REASON }))
        .status,
    ).toBe(201);
    expect(store.addRule).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({ subject: evm.toLowerCase() }),
    );
    expect(store.addRule).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({ subject: sol }));
    expect(required).toHaveBeenCalledWith('access-rule.add');
  });

  it.each([
    { effect: 'ban', subjectKind: 'address', subject: '0x12', reason: REASON },
    { effect: 'ban', subjectKind: 'principal', subject: 'not-a-uuid', reason: REASON },
    { effect: 'mute', subjectKind: 'identity', subject: 'did:privy:x', reason: REASON },
    { effect: 'ban', subjectKind: 'identity', subject: 'did:privy:x' },
    { effect: 'ban', subjectKind: 'wallet', subject: 'x', reason: REASON },
  ])('refuses %j', async (bad) => {
    const { call, store } = await make();
    expect((await call('POST', '/access/rules', bad)).status).toBe(400);
    expect(store.addRule).not.toHaveBeenCalled();
  });

  it('revokes with a reason, and answers 404 for one not in force', async () => {
    const id = 'b0000000-0000-4000-8000-000000000002';
    const { call, store } = await make();
    expect((await call('POST', `/access/rules/${id}/revoke`, { reason: REASON })).status).toBe(204);
    expect(store.revokeRule).toHaveBeenCalledWith(expect.anything(), id, REASON);
    const gone = await make({
      revokeRule: async () => Promise.reject(Object.assign(new Error('x'), { code: 'not_found' })),
    });
    expect((await gone.call('POST', `/access/rules/${id}/revoke`, { reason: REASON })).status).toBe(404);
  });

  it('changes nothing without the step-up, and answers a refused role', async () => {
    const guarded = await make({}, false);
    expect(
      (
        await guarded.call('POST', '/access/rules', {
          effect: 'ban',
          subjectKind: 'identity',
          subject: 'x',
          reason: REASON,
        })
      ).status,
    ).toBe(403);
    expect((await guarded.call('POST', '/access/invitations', { reason: REASON })).status).toBe(403);
    expect(guarded.store.addRule).not.toHaveBeenCalled();
    expect(guarded.store.invite).not.toHaveBeenCalled();
    const denied = await make({
      addRule: async () => Promise.reject(Object.assign(new Error('role'), { code: '42501' })),
    });
    expect(
      (
        await denied.call('POST', '/access/rules', {
          effect: 'ban',
          subjectKind: 'identity',
          subject: 'x',
          reason: REASON,
        })
      ).status,
    ).toBe(403);
  });
});
