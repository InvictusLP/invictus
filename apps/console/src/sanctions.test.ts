import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { registerSanctions, type SanctionsStore, solanaBytes } from './sanctions.ts';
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

const REFRESHED = new Date('2026-11-12T00:00:00Z');
const EVM = `0x${'ab'.repeat(20)}`;

async function get(path: string, store: Partial<SanctionsStore> = {}) {
  const full: SanctionsStore = {
    lookup: vi.fn(async () => null),
    summary: async () => ({ count: 3, refreshedAt: REFRESHED }),
    ...store,
  };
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
    modules: (instance) => registerSanctions(instance, { store: full }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const res = await fetch(base + path, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, store: full };
}

describe('solanaBytes', () => {
  it('decodes a 32-byte account and refuses what is not base58', () => {
    expect(solanaBytes('11111111111111111111111111111111')).toEqual(Buffer.alloc(32));
    expect(solanaBytes('11111111111111111111111111111112')?.at(31)).toBe(1);
    expect(solanaBytes('0OIl')).toBeNull();
    expect(solanaBytes('z'.repeat(50))).toBeNull();
  });
});

describe('sanctions', () => {
  it('summarises the list, and says unavailable while it is empty', async () => {
    expect((await get('/sanctions')).body).toEqual({ state: 'exact', count: 3, refreshedAt: REFRESHED.toISOString() });
    const empty = await get('/sanctions', { summary: async () => ({ count: 0, refreshedAt: null }) });
    expect(empty.body.state).toBe('unavailable');
  });

  it('finds a listed address and clears one that is not, each with the list age', async () => {
    const hit = await get(`/sanctions/lookup?address=${EVM}`, {
      lookup: async () => ({ listEntry: 'SDN 1', listedOn: new Date('2024-01-02T00:00:00Z'), refreshedAt: REFRESHED }),
    });
    expect(hit.body).toMatchObject({ listed: true, entry: 'SDN 1', listedOn: '2024-01-02' });
    const clear = await get(`/sanctions/lookup?address=${EVM}`);
    expect(clear.body).toEqual({ state: 'exact', listed: false, listRefreshedAt: REFRESHED.toISOString() });
    expect(vi.mocked(clear.store.lookup)).toHaveBeenCalledWith('evm', Buffer.alloc(20, 0xab));
  });

  it('does not clear an address while the list is empty', async () => {
    const res = await get(`/sanctions/lookup?address=${EVM}`, {
      summary: async () => ({ count: 0, refreshedAt: null }),
    });
    expect(res.body.state).toBe('unavailable');
    expect(vi.mocked(res.store.lookup)).not.toHaveBeenCalled();
  });

  it.each(['', 'address=0x12', `address=${'1'.repeat(33)}0`, 'address=short', 'x=1'])(
    'refuses the query %s',
    async (bad) => {
      expect((await get(`/sanctions/lookup?${bad}`)).status).toBe(400);
    },
  );
});
