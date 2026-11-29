import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type OperationsStore, registerOperations } from './operations.ts';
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

async function get(stuck: OperationsStore['stuck']) {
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
      registerOperations(instance, {
        now: () => at,
        settings: () => ({ stuckAfterMinutes: 30, limit: 2 }),
        store: { stuck },
      }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return fetch(`${base}/operations/stuck`, { headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=op` } });
}

const op = (n: number) => ({
  publicId: `op${n}`,
  kind: 'swap',
  chainNo: 1,
  status: 'pending' as const,
  createdAt: new Date(at.getTime() - 3_600_000),
  updatedAt: new Date(at.getTime() - 3_000_000 - n * 1000),
});

describe('stuck operations', () => {
  it('reads those unchanged for the configured minutes, with how long they have stood', async () => {
    const stuck = vi.fn(async () => [op(0)]);
    const body = (await (await get(stuck)).json()) as { items: unknown[]; stuckAfterMinutes: number };
    expect(stuck).toHaveBeenCalledWith(new Date(at.getTime() - 30 * 60_000), 3);
    expect(body.stuckAfterMinutes).toBe(30);
    expect(body.items).toEqual([
      {
        id: 'op0',
        kind: 'swap',
        chainNo: 1,
        status: 'pending',
        createdAt: new Date(at.getTime() - 3_600_000).toISOString(),
        updatedAt: new Date(at.getTime() - 3_000_000).toISOString(),
        stuckForSeconds: 3000,
      },
    ]);
  });

  it('says it cut the list at the limit, and shows no account or request', async () => {
    const body = (await (await get(async () => [op(0), op(1), op(2)])).json()) as {
      items: object[];
      truncated: boolean;
    };
    expect(body.truncated).toBe(true);
    expect(body.items).toHaveLength(2);
    expect(Object.keys(body.items[0] ?? {})).not.toEqual(expect.arrayContaining(['principalId', 'request']));
  });

  it('is an error, never an empty list, when the database cannot answer', async () => {
    expect((await get(async () => Promise.reject(new Error('down')))).status).toBe(500);
  });
});
