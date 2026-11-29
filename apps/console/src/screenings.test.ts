import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { solanaBytes } from './sanctions.ts';
import { registerScreenings, type ScreeningsStore } from './screenings.ts';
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

async function get(path: string, hits: ScreeningsStore['hits']) {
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
    modules: (instance) => registerScreenings(instance, { store: { hits } }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(base + path, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

const hit = (n: number, vm: 'evm' | 'svm', address: Buffer) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  vm,
  address,
  purpose: 'link' as const,
  checkedAt: new Date(at.getTime() - n * 1000),
});

describe('screenings', () => {
  it('shows an EVM address as 0x hex and a Solana one as base58, with the chain', async () => {
    const solana = Buffer.concat([Buffer.alloc(2), Buffer.alloc(30, 7)]);
    const res = await get('/screenings', async () => [hit(1, 'evm', Buffer.alloc(20, 0xab)), hit(2, 'svm', solana)]);
    const { items } = (await res.json()) as { items: { address: string }[] };
    expect(items[0]?.address).toBe(`0x${'ab'.repeat(20)}`);
    expect(items[1]?.address.startsWith('11')).toBe(true);
    expect(solanaBytes(items[1]?.address ?? '')).toEqual(solana);
  });

  it('pages by keyset: one extra row decides the cursor, which the next call decodes', async () => {
    const hits = vi.fn(async ({ limit }: { limit: number }) =>
      [
        hit(1, 'evm', Buffer.alloc(20, 1)),
        hit(2, 'evm', Buffer.alloc(20, 2)),
        hit(3, 'evm', Buffer.alloc(20, 3)),
      ].slice(0, limit),
    );
    const first = (await (await get('/screenings?limit=2', hits)).json()) as { items: unknown[]; nextCursor: string };
    expect(first.items).toHaveLength(2);
    expect(hits).toHaveBeenCalledWith({ limit: 3, after: null });
    await get(`/screenings?limit=2&cursor=${first.nextCursor}`, hits);
    expect(hits).toHaveBeenLastCalledWith({
      limit: 3,
      after: { checkedAt: new Date(at.getTime() - 2000), id: expect.any(String) },
    });
  });

  it('has no next cursor on the last page, and refuses a bad cursor or limit', async () => {
    const one = (await (await get('/screenings', async () => [hit(1, 'evm', Buffer.alloc(20))])).json()) as {
      nextCursor: unknown;
    };
    expect(one.nextCursor).toBeNull();
    expect((await get('/screenings?cursor=garbage', async () => [])).status).toBe(400);
    expect((await get('/screenings?limit=101', async () => [])).status).toBe(400);
  });
});
