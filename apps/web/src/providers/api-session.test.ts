import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/turnstile', () => ({ turnstileToken: vi.fn(async () => 'XXXX.DUMMY.TOKEN.XXXX') }));

import { closeSession, openSession } from './api-session';

const account = {
  id: 'acct-0001',
  username: null,
  picture: null,
  identities: [],
  wallets: [],
  consents: [],
  requiredConsents: [],
  mfa: null,
  createdAt: 1,
  asOf: 2,
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_MOCK_MODE', 'false');
  vi.stubEnv('NEXT_PUBLIC_POSITIONS_BOUND_SESSION', 'false');
  vi.stubEnv('NEXT_PUBLIC_API_ORIGIN', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('openSession', () => {
  it('sends both tokens with a key and returns the account', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(account), { status: 201 }));
    vi.stubGlobal('fetch', fetcher);
    const opened = await openSession(async () => 'privy-token', 'site-key');
    expect(opened.id).toBe('acct-0001');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/v1/session');
    expect(init.credentials).toBe('include');
    expect(JSON.parse(String(init.body))).toEqual({
      privyToken: 'privy-token',
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
    });
    expect((init.headers as Record<string, string>)['idempotency-key']).toMatch(/^session-/);
  });

  it('refuses without a site key, and sends nothing', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(openSession(async () => 'privy-token', null)).rejects.toThrow('site key');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses without a vendor token, and sends nothing', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(openSession(async () => null, 'site-key')).rejects.toThrow('no token');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('fails with the API refusal and keeps no account', async () => {
    const problem = { type: 'about:blank', title: 'Forbidden', status: 403, code: 'challenge_failed' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(problem), { status: 403 })),
    );
    await expect(openSession(async () => 'privy-token', 'site-key')).rejects.toMatchObject({ kind: 'rejected' });
  });
});

describe('closeSession', () => {
  it('deletes the session', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetcher);
    await closeSession();
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('DELETE');
  });
});

describe('account-bound session opening', () => {
  it('keeps the issuer and logout on this origin and retains the exact marker', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSITIONS_BOUND_SESSION', 'true');
    vi.stubEnv('NEXT_PUBLIC_API_ORIGIN', 'https://api.example.test');
    const binding = 'b'.repeat(64);
    const fetcher = vi.fn(async (_url: string, init: RequestInit) =>
      init.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : Response.json(account, { status: 201, headers: { 'Invictus-Account-Binding': binding } }),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(openSession(async () => 'privy-token', 'site-key')).resolves.toMatchObject({
      id: account.id,
      positionsBinding: binding,
    });
    await closeSession();
    expect(fetcher.mock.calls.map(([url, init]) => [url, init.method, init.mode, init.redirect])).toEqual([
      ['/v1/session', 'POST', 'same-origin', 'error'],
      ['/v1/session', 'DELETE', 'same-origin', 'error'],
    ]);
  });

  it.each([undefined, 'NOT-A-MARKER', `${'c'.repeat(64)}, ${'d'.repeat(64)}`])(
    'does not accept successful account JSON without exactly one valid marker',
    async (binding) => {
      vi.stubEnv('NEXT_PUBLIC_POSITIONS_BOUND_SESSION', 'true');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json(account, {
            status: 201,
            ...(binding ? { headers: { 'Invictus-Account-Binding': binding } } : {}),
          }),
        ),
      );
      await expect(openSession(async () => 'privy-token', 'site-key')).rejects.toThrow('confirm the Positions account');
    },
  );

  it('discards an old response even if fetch finishes after cancellation', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSITIONS_BOUND_SESSION', 'true');
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        controller.abort();
        return Response.json(account, {
          status: 201,
          headers: { 'Invictus-Account-Binding': 'e'.repeat(64) },
        });
      }),
    );
    await expect(openSession(async () => 'privy-token', 'site-key', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
