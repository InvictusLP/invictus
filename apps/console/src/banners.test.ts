import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type BannersStore, registerBanners } from './banners.ts';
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

async function make(overrides: Partial<BannersStore> = {}, stepUp = true) {
  const store: BannersStore = {
    list: vi.fn(async () => [
      { id: 'banner-0001', level: 'info' as const, message: 'Scheduled work', link: null, startsAt: at, endsAt: null },
    ]),
    create: vi.fn(async () => 'banner-0002'),
    end: vi.fn(async () => undefined),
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
      registerBanners(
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

describe('banners', () => {
  it('lists the banners in force or scheduled, with the clock it was asked at', async () => {
    const { call, store } = await make();
    const { items } = (await (await call('GET', '/banners')).json()) as { items: { id: string; endsAt: unknown }[] };
    expect(items).toEqual([expect.objectContaining({ id: 'banner-0001', endsAt: null })]);
    expect(store.list).toHaveBeenCalledWith(at, 50);
  });

  it('schedules from now when no start is given, behind a step-up', async () => {
    const { call, store, required } = await make();
    const res = await call('POST', '/banners', {
      level: 'warning',
      message: 'Slow swaps',
      link: { label: 'Status', url: '/status' },
    });
    expect(res.status).toBe(201);
    expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      level: 'warning',
      message: 'Slow swaps',
      link: { label: 'Status', url: '/status' },
      startsAt: at,
      endsAt: null,
    });
    expect(required).toHaveBeenCalledWith('banner.create');
  });

  it.each([
    { level: 'loud', message: 'x' },
    { level: 'info', message: '' },
    { level: 'info', message: 'x'.repeat(281) },
    { level: 'info', message: 'x', link: { label: 'x', url: 'javascript:alert(1)' } },
    { level: 'info', message: 'x', startsAt: '2026-11-09T00:00:00Z', endsAt: '2026-11-08T00:00:00Z' },
    { level: 'info', message: 'x', startsAt: '2027-06-01T00:00:00Z' },
    { level: 'info', message: 'x', startsAt: 'tomorrow' },
    { level: 'info', message: 'x', extra: 1 },
  ])('refuses %j', async (bad) => {
    const { call, store } = await make();
    expect((await call('POST', '/banners', bad)).status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('ends a banner by its id behind a step-up, and refuses an id that is not one', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', '/banners/banner-0001/end', {})).status).toBe(204);
    expect(store.end).toHaveBeenCalledWith(expect.anything(), 'banner-0001', at);
    expect(required).toHaveBeenCalledWith('banner.end');
    expect((await call('POST', '/banners/a b/end', {})).status).toBe(400);
  });

  it('changes nothing without the step-up, and answers role, unknown and ended', async () => {
    const guarded = await make({}, false);
    expect((await guarded.call('POST', '/banners', { level: 'info', message: 'x' })).status).toBe(403);
    expect((await guarded.call('POST', '/banners/banner-0001/end', {})).status).toBe(403);
    expect(guarded.store.create).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    for (const [code, status] of [
      ['42501', 403],
      ['not_found', 404],
      ['ended', 409],
    ] as const)
      expect((await (await make({ end: fail(code) })).call('POST', '/banners/banner-0001/end', {})).status).toBe(
        status,
      );
    expect(
      (await (await make({ create: fail('42501') })).call('POST', '/banners', { level: 'critical', message: 'x' }))
        .status,
    ).toBe(403);
  });
});
