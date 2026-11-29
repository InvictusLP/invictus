import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type AuditStore, csvCell, registerAuditLog } from './audit-log.ts';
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
const NOW = new Date('2026-11-09T12:00:00Z');
const row = (id: number, subject: string, details: unknown = { n: 1 }) => ({
  id: BigInt(id),
  occurredAt: new Date(NOW.getTime() - id * 1000),
  actorKind: 'maintainer',
  actorId: operator.id,
  action: 'flag_set',
  subject,
  details,
});

async function make(overrides: Partial<AuditStore> = {}, stepUp = true) {
  const store: AuditStore = {
    read: vi.fn(async () => [row(1, 'a'), row(2, 'b')]),
    verify: vi.fn(async () => ({ checked: 2, firstBad: null })),
    recordExport: vi.fn(async () => undefined),
    ...overrides,
  };
  const required = vi.fn();
  const app = await buildServer({
    origin: ORIGIN,
    settings: () => ({ ...defaultAccess, ipAllowlist: ['127.0.0.1/32'] }),
    now: () => NOW,
    session: async (key) => (key.tokenHash.equals(sha256('op')) ? operator : null),
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: () => undefined,
    stepUp: () => ({ require: () => async () => undefined }),
    modules: (instance) =>
      registerAuditLog(
        instance,
        {
          require: (action) => async (_request, reply) => {
            required(action);
            if (!stepUp) return reply.code(403).send();
          },
        },
        { store, now: () => NOW },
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

describe('audit log viewer', () => {
  it('reads a page filtered, defaulting to the last seven days, with a cursor only when the page is full', async () => {
    const { call, store } = await make();
    const full = (await (await call('GET', '/audit?limit=2&action=flag_set')).json()) as {
      items: { id: string }[];
      next: string | null;
    };
    expect(full.items.map((item) => item.id)).toEqual(['1', '2']);
    expect(full.next).not.toBeNull();
    expect(store.read).toHaveBeenCalledWith(
      operator.id,
      expect.objectContaining({ action: 'flag_set', limit: 2, from: new Date('2026-11-02T12:00:00Z'), to: NOW }),
    );
    const short = (await (await call('GET', '/audit?limit=5')).json()) as { next: string | null };
    expect(short.next).toBeNull();
    await call('GET', `/audit?limit=2&cursor=${full.next}`);
    expect(store.read).toHaveBeenLastCalledWith(
      operator.id,
      expect.objectContaining({ after: { occurredAt: new Date(NOW.getTime() - 2000), id: 2n } }),
    );
  });

  it('refuses a window over 31 days, a backwards one, a bad cursor and a field it does not know', async () => {
    const { call, store } = await make();
    expect((await call('GET', '/audit?from=2026-01-01T00:00:00Z&to=2026-11-01T00:00:00Z')).status).toBe(400);
    expect((await call('GET', '/audit?from=2026-11-05T00:00:00Z&to=2026-11-01T00:00:00Z')).status).toBe(400);
    expect((await call('GET', '/audit?cursor=nonsense')).status).toBe(400);
    expect((await call('GET', '/audit?extra=1')).status).toBe(400);
    expect((await call('GET', '/audit?limit=500')).status).toBe(400);
    expect(store.read).not.toHaveBeenCalled();
  });

  it('checks the chain and names the first row that does not hold', async () => {
    expect(await (await (await make()).call('GET', '/audit/verify')).json()).toEqual({
      checked: 2,
      intact: true,
      firstBad: null,
    });
    const broken = await make({ verify: async () => ({ checked: 9, firstBad: 4n }) });
    expect(await (await broken.call('GET', '/audit/verify?last=9')).json()).toEqual({
      checked: 9,
      intact: false,
      firstBad: '4',
    });
    expect((await broken.call('GET', '/audit/verify?last=0')).status).toBe(400);
  });

  it('exports a bounded CSV behind a step-up and records only the count', async () => {
    const { call, store, required } = await make({
      read: vi.fn(async () => [row(1, '=SUM(A1)'), row(2, 'a,"b"', { x: 'y' })]),
    });
    const response = await call('POST', '/audit/export', { action: 'flag_set' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    const text = await response.text();
    expect(text.split('\n')[0]).toBe('id,occurred_at,actor_kind,actor_id,action,subject,details');
    expect(text).toContain("'=SUM(A1)");
    expect(text).toContain('"a,""b"""');
    expect(required).toHaveBeenCalledWith('audit.export');
    expect(store.recordExport).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), 2);
  });

  it('pages the export and stops at ten thousand rows', async () => {
    const read = vi.fn(async (_id: string, query: { limit: number }) =>
      Array.from({ length: query.limit }, (_, i) => row(i + 1, 's')),
    );
    const { call, store } = await make({ read });
    await call('POST', '/audit/export', {});
    expect(store.recordExport).toHaveBeenCalledWith(expect.anything(), 10_000);
    expect(read).toHaveBeenCalledTimes(10);
  });

  it('exports nothing without the step-up, and answers a refused role with 403', async () => {
    const guarded = await make({}, false);
    expect((await guarded.call('POST', '/audit/export', {})).status).toBe(403);
    expect(guarded.store.recordExport).not.toHaveBeenCalled();
    const denied = await make({
      read: async () => Promise.reject(Object.assign(new Error('role'), { code: '42501' })),
    });
    expect((await denied.call('GET', '/audit')).status).toBe(403);
  });
});

describe('csvCell', () => {
  it('keeps a formula as text and escapes what would break a row', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+x')).toBe("'+x");
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell(null)).toBe('');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });
});
