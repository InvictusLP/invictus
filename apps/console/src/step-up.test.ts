import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticator, ORIGIN } from '../tests/fixtures/authenticator.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess } from './settings.ts';
import { registerStepUp } from './step-up.ts';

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

const alice = { id: 'm1', sessionId: 's1', name: 'Alice', login: 'alice@example.org', role: 'operator' as const };
const bob = { id: 'm2', sessionId: 's2', name: 'Bob', login: 'bob@example.org', role: 'admin' as const };

/** Two maintainers with a passkey each; `change` is a route that needs a step-up for the action `fee.set`. */
async function make(clock = { at: new Date('2026-11-09T12:00:00Z') }) {
  const devices = new Map([
    ['m1', authenticator()],
    ['m2', authenticator()],
  ]);
  const counters = new Map<string, bigint>();
  const audit = vi.fn(async () => undefined);
  const publicKeys = new Map<string, Buffer>();
  const changed = vi.fn();
  const settings = () => ({ ...defaultAccess, ipAllowlist: ['127.0.0.1/32'] });
  const now = () => clock.at;
  const app = await buildServer({
    origin: ORIGIN,
    settings,
    now,
    session: async (key) =>
      key.tokenHash.equals(sha256('alice')) ? alice : key.tokenHash.equals(sha256('bob')) ? bob : null,
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: (instance) =>
      registerStepUp(instance, {
        origin: ORIGIN,
        now,
        store: {
          listPasskeyIds: async (id) => [Buffer.from(devices.get(id)?.id ?? '', 'base64url')],
          findPasskey: async (credentialId) => {
            const entry = [...devices].find(([, device]) => device.id === credentialId.toString('base64url'));
            if (!entry) return null;
            const [maintainerId, device] = entry;
            return {
              passkeyId: maintainerId,
              maintainerId,
              name: maintainerId,
              role: 'operator',
              publicKey: publicKeys.get(maintainerId) ?? device.publicKeyCose,
              signCount: counters.get(maintainerId) ?? 0n,
            };
          },
          advanceSignCount: async (id, count) => {
            if (count <= (counters.get(id) ?? 0n)) return false;
            counters.set(id, count);
            return true;
          },
          audit,
        },
      }),
    modules: (instance, gate) => {
      instance.post('/fee', { preHandler: gate.require('fee.set') }, async () => {
        changed();
        return { ok: true };
      });
    },
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const call = (who: string, path: string, body: unknown = {}, extra: Record<string, string> = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: `${SESSION_COOKIE}=${who}`, ...extra },
      body: JSON.stringify(body),
    });
  /** The whole ceremony for `who`, answered by `device` at `count`. */
  const grant = async (who: string, action: string, device = devices.get(who === 'alice' ? 'm1' : 'm2'), count = 1) => {
    const asked = (await (await call(who, '/step-up/options', { action })).json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    return call(who, '/step-up/verify', {
      challengeId: asked.challengeId,
      response: device?.assert(asked.options.challenge, count),
    });
  };
  return { call, grant, audit, changed, devices, clock };
}

const grantOf = async (response: Response) => ((await response.json()) as { grant: string }).grant;

describe('step-up before a change', () => {
  it('refuses a change with no grant', async () => {
    const { call, changed } = await make();
    expect((await call('alice', '/fee')).status).toBe(403);
    expect(changed).not.toHaveBeenCalled();
  });

  it('lets a change through once with the grant of a fresh assertion, and audits the step-up', async () => {
    const { call, grant, audit, changed } = await make();
    const given = await grant('alice', 'fee.set');
    expect(given.status).toBe(200);
    const token = await grantOf(given);
    expect((await call('alice', '/fee', {}, { 'x-step-up': token })).status).toBe(200);
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await call('alice', '/fee', {}, { 'x-step-up': token })).status).toBe(403);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ maintainerId: 'm1', action: 'step_up', subject: 'fee.set' }),
    );
  });

  it('refuses a grant used for another action, by another session, or after five minutes', async () => {
    const { call, grant, clock } = await make();
    const other = await grantOf(await grant('alice', 'ban.set'));
    expect((await call('alice', '/fee', {}, { 'x-step-up': other })).status).toBe(403);
    const mine = await grantOf(await grant('alice', 'fee.set', undefined, 2));
    expect((await call('bob', '/fee', {}, { 'x-step-up': mine })).status).toBe(403);
    const late = await grantOf(await grant('alice', 'fee.set', undefined, 3));
    clock.at = new Date(clock.at.getTime() + 300_001);
    expect((await call('alice', '/fee', {}, { 'x-step-up': late })).status).toBe(403);
  });

  it("refuses another maintainer's passkey, a replayed counter and a challenge answered after five minutes", async () => {
    const { call, grant, devices, clock } = await make();
    expect((await grant('alice', 'fee.set', devices.get('m2'))).status).toBe(403);
    expect((await grant('alice', 'fee.set', undefined, 4)).status).toBe(200);
    expect((await grant('alice', 'fee.set', undefined, 4)).status).toBe(403);
    const asked = (await (await call('alice', '/step-up/options', { action: 'fee.set' })).json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    clock.at = new Date(clock.at.getTime() + 300_001);
    const late = await call('alice', '/step-up/verify', {
      challengeId: asked.challengeId,
      response: devices.get('m1')?.assert(asked.options.challenge, 9),
    });
    expect(late.status).toBe(403);
  });

  it('needs a session to ask', async () => {
    const { call } = await make();
    expect((await call('nobody', '/step-up/options', { action: 'fee.set' })).status).toBe(401);
  });
});
