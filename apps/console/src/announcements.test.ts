import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORIGIN } from '../tests/fixtures/authenticator.ts';
import { type AnnouncementsStore, registerAnnouncements } from './announcements.ts';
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

async function make(overrides: Partial<AnnouncementsStore> = {}, stepUp = true) {
  const store: AnnouncementsStore = {
    list: vi.fn(async () => [{ id: ID, publicId: 'abcdefgh', releaseVersion: '1.0.0', publishedAt: null, slides: 2 }]),
    create: vi.fn(async () => ID),
    setPublished: vi.fn(async () => undefined),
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
      registerAnnouncements(
        instance,
        {
          require: (action) => async (_request, reply) => {
            required(action);
            if (!stepUp) return reply.code(403).send();
          },
        },
        { store },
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

const ID = 'c0000001-0000-4000-8000-000000000000';
const SLIDE = { title: 'One', body: 'First' };

describe('announcements', () => {
  it('lists them', async () => {
    const { call } = await make();
    const { items } = (await (await call('GET', '/announcements')).json()) as {
      items: { releaseVersion: string; slides: number }[];
    };
    expect(items).toEqual([expect.objectContaining({ releaseVersion: '1.0.0', slides: 2 })]);
  });

  it('writes a draft behind a step-up, a missing link as null', async () => {
    const { call, store, required } = await make();
    const res = await call('POST', '/announcements', {
      releaseVersion: '1.2.3',
      slides: [SLIDE, { ...SLIDE, link: { label: 'Read', url: '/pools' } }],
    });
    expect(res.status).toBe(201);
    expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ actorId: operator.id }), {
      releaseVersion: '1.2.3',
      slides: [
        { ...SLIDE, link: null },
        { ...SLIDE, link: { label: 'Read', url: '/pools' } },
      ],
    });
    expect(required).toHaveBeenCalledWith('announcement.create');
  });

  it.each([
    { releaseVersion: 'v1', slides: [SLIDE] },
    { releaseVersion: '1.0.0', slides: [] },
    { releaseVersion: '1.0.0', slides: Array.from({ length: 11 }, () => SLIDE) },
    { releaseVersion: '1.0.0', slides: [{ ...SLIDE, media_url: 'https://x' }] },
    { releaseVersion: '1.0.0', slides: [{ ...SLIDE, link: { label: 'x', url: 'javascript:alert(1)' } }] },
    { releaseVersion: '1.0.0', slides: [{ ...SLIDE, link: { label: 'x', url: '//evil.example' } }] },
    { releaseVersion: '1.0.0', slides: [{ ...SLIDE, link: { label: 'x', url: 'http://plain.example' } }] },
    { releaseVersion: '1.0.0', slides: [{ title: '', body: 'x' }] },
  ])('refuses %j', async (bad) => {
    const { call, store } = await make();
    expect((await call('POST', '/announcements', bad)).status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('publishes and withdraws, each behind its own step-up', async () => {
    const { call, store, required } = await make();
    expect((await call('POST', `/announcements/${ID}/publish`, {})).status).toBe(204);
    expect((await call('POST', `/announcements/${ID}/withdraw`, {})).status).toBe(204);
    expect(vi.mocked(store.setPublished).mock.calls.map(([, change]) => change.published)).toEqual([true, false]);
    expect(required.mock.calls.map(([action]) => action)).toEqual(['announcement.publish', 'announcement.withdraw']);
    expect((await call('POST', '/announcements/nope/publish', {})).status).toBe(400);
  });

  it('changes nothing without the step-up, and answers role, unknown and wrong state', async () => {
    const guarded = await make({}, false);
    expect((await guarded.call('POST', `/announcements/${ID}/publish`, {})).status).toBe(403);
    expect(guarded.store.setPublished).not.toHaveBeenCalled();
    const fail = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    for (const [code, status] of [
      ['42501', 403],
      ['not_found', 404],
      ['state', 409],
    ] as const)
      expect(
        (await (await make({ setPublished: fail(code) })).call('POST', `/announcements/${ID}/publish`, {})).status,
      ).toBe(status);
    expect(
      (
        await (
          await make({ create: fail('42501') })
        ).call('POST', '/announcements', { releaseVersion: '1.0.0', slides: [SLIDE] })
      ).status,
    ).toBe(403);
  });
});
