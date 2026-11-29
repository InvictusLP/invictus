import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { registerHealth } from './health.ts';
import { buildServer } from './server.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import { defaultAccess, defaultHealth } from './settings.ts';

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

const chain = {
  chainNo: 1,
  slug: 'base',
  head: { latestBlock: 1000n, updatedAt: new Date(at.getTime() - 10_000) },
  cursors: [
    { dataset: 'swaps', cursorBlock: 995n, updatedAt: new Date(at.getTime() - 5000) },
    { dataset: 'pools', cursorBlock: 900n, updatedAt: new Date(at.getTime() - 3_600_000) },
  ],
};
const rpc = (over = {}) => ({
  chainNo: 1,
  provider: 'alpha',
  latencyMs: 42,
  checkedAt: new Date(at.getTime() - 60_000),
  requests: 100n,
  errors: 4n,
  ...over,
});

async function get(chains: unknown[], providers: unknown[]) {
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
      registerHealth(instance, {
        now: () => at,
        settings: () => defaultHealth,
        store: { chains: async () => chains as never, rpc: async () => providers as never },
      }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const res = await fetch(`${base}/health`, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

describe('health', () => {
  it('shows each figure with its state and age: fresh exact, old stale', async () => {
    const { status, body } = await get([chain], [rpc()]);
    expect(status).toBe(200);
    expect(body.chains[0].head).toEqual({ state: 'exact', value: '1000', ageSeconds: 10 });
    const [swaps, pools] = body.chains[0].datasets;
    expect(swaps.lagBlocks).toEqual({ state: 'exact', value: '5', ageSeconds: 5 });
    expect(pools.lagBlocks).toMatchObject({ state: 'stale', value: '100', ageSeconds: 3600 });
    expect(body.providers[0]).toMatchObject({ chain: 'base', provider: 'alpha', requests: '100', errors: '4' });
    expect(body.providers[0].errorRate).toMatchObject({ state: 'exact', value: '0.0400' });
  });

  it('says unavailable with a reason, never zero, for what it cannot read', async () => {
    const { body } = await get([{ ...chain, head: null }], [rpc({ latencyMs: null, requests: 0n, errors: 0n })]);
    expect(body.chains[0].head).toEqual({ state: 'unavailable', reason: expect.any(String) });
    expect(body.chains[0].datasets[0].lagBlocks.state).toBe('unavailable');
    expect(body.providers[0].latencyMs.state).toBe('unavailable');
    expect(body.providers[0].errorRate).toEqual({ state: 'unavailable', reason: 'no calls in the window' });
    expect(body.queues.state).toBe('unavailable');
    expect(body.providerBudgets.state).toBe('unavailable');
  });
});
