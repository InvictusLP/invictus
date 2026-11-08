import { accountSchema } from '@invictus/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_MOCK_MODE = 'false';
  return {
    query: {} as Record<string, unknown>,
    account: 'acct-1' as string | null,
    mutation: undefined as unknown,
    post: vi.fn(),
  };
});
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => state.query,
  useMutation: (options: unknown) => {
    state.mutation = options;
    return { isPending: false, mutate: vi.fn() };
  },
  useQueryClient: () => ({}),
}));
vi.mock('@/api', async (original) => ({ ...(await original<object>()), post: state.post }));
vi.mock('@/providers/auth', () => ({
  useAccountId: () => state.account,
  useAuth: () => ({ status: 'signed-in', signOut: vi.fn() }),
}));

const { ConsentGate } = await import('./consent-gate');
const show = () => renderToStaticMarkup(<ConsentGate>APP</ConsentGate>);
const required = [
  { kind: 'terms', version: '2', url: '/terms' },
  { kind: 'risk', version: '1', url: '/risk' },
] as const;

beforeEach(() => {
  state.account = 'acct-1';
  state.query = {};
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

  it('shows the app to a visitor with no account', () => {
    state.account = null;
    expect(show()).toContain('APP');
  });
});

it('submits only the consent identity with account validation and the existing key', async () => {
  show();
  const mutation = state.mutation as { mutationFn: (text: (typeof required)[number]) => Promise<unknown> };
  await mutation.mutationFn(required[0]);
  expect(state.post).toHaveBeenCalledWith('/v1/me/consents', { kind: 'terms', version: '2' }, accountSchema, {
    idempotencyKey: 'consent-terms-2',
  });
});
