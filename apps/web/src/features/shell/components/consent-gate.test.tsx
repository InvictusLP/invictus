import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_MOCK_MODE = 'false';
  return { query: {} as Record<string, unknown>, account: 'acct-1' as string | null, path: '/' };
});
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => state.query,
  useMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useQueryClient: () => ({}),
}));
vi.mock('next/navigation', () => ({ usePathname: () => state.path }));
vi.mock('@/providers/auth', () => ({
  useAccountId: () => state.account,
  useAuth: () => ({ status: 'signed-in', signOut: vi.fn() }),
}));

const { ConsentGate } = await import('./consent-gate');
const show = () => renderToStaticMarkup(<ConsentGate>APP</ConsentGate>);
const required = [
  { kind: 'terms', version: '2', url: '/terms' },
  { kind: 'risk', version: '1', url: '/risk' },
];

beforeEach(() => {
  state.account = 'acct-1';
  state.query = {};
  state.path = '/';
});

describe('ConsentGate', () => {
  it('shows the app when nothing is required', () => {
    state.query = { data: { requiredConsents: [] } };
    expect(show()).toContain('APP');
  });

  it('holds the app back and offers each required text', () => {
    state.query = { data: { requiredConsents: required } };
    const html = show();
    expect(html).not.toContain('APP');
    expect(html).toContain('Terms of use');
    expect(html).toContain('Risk disclosure');
    expect(html).toContain('href="/terms"');
    expect(html).toContain('Sign out');
  });

  it('fails closed while the account is being read', () => {
    expect(show()).not.toContain('APP');
  });

  it('fails closed when the account cannot be read', () => {
    state.query = { isError: true, error: new Error('down'), refetch: vi.fn() };
    expect(show()).not.toContain('APP');
  });

  it.each(['/terms', '/privacy/', '/risk'])('keeps the legal text %s readable while a text is required', (path) => {
    state.path = path;
    state.query = { data: { requiredConsents: required } };
    expect(show()).toContain('APP');
  });

  it('shows the app to a visitor with no account', () => {
    state.account = null;
    expect(show()).toContain('APP');
  });
});
