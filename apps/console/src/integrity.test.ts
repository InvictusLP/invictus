import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type IntegrityStore, registerIntegrity } from './integrity.ts';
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

async function get(path: string, store: Partial<IntegrityStore>) {
  const full: IntegrityStore = { latest: async () => [], mismatches: async () => [], ...store };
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
    modules: (instance) => registerIntegrity(instance, { store: full }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(base + path, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

describe('integrity', () => {
  it('lists the latest checks with block and time as text', async () => {
    const res = await get('/integrity/checks', {
      latest: async () => [
        {
          id: 9,
          deploymentId: 1,
          chainNo: 1,
          deployment: 'v3',
          name: 'pool_state',
          atBlock: 123456789012345678n,
          checked: 40,
          mismatches: 2,
          checkedAt: at,
        },
      ],
    });
    expect(await res.json()).toEqual({
      items: [
        {
          id: 9,
          chainNo: 1,
          deployment: 'v3',
          name: 'pool_state',
          atBlock: '123456789012345678',
          checked: 40,
          mismatches: 2,
          checkedAt: at.toISOString(),
        },
      ],
    });
  });

  it('says there are none rather than clean when no check has run', async () => {
    expect(await (await get('/integrity/checks', {})).json()).toEqual({ items: [] });
  });

  it("reads one check's mismatches, bounded, and says when it cut them", async () => {
    const mismatches = vi.fn(async (_id: number, limit: number) =>
      Array.from({ length: limit }, (_, i) => ({ subject: `p${i}`, field: 'liquidity', stored: '1', onchain: null })),
    );
    const body = (await (await get('/integrity/checks/9/mismatches', { mismatches })).json()) as {
      items: unknown[];
      truncated: boolean;
    };
    expect(mismatches).toHaveBeenCalledWith(9, 201);
    expect(body.items).toHaveLength(200);
    expect(body.truncated).toBe(true);
  });

  it.each(['0', 'x', '1.5'])('answers 404 for the check id %s', async (id) => {
    expect((await get(`/integrity/checks/${id}/mismatches`, {})).status).toBe(404);
  });
});
