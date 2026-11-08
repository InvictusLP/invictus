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

beforeEach(() => vi.stubEnv('NEXT_PUBLIC_MOCK_MODE', 'false'));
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
