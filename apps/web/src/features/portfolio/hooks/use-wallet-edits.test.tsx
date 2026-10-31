import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { post } from '@/api';
import { type AuthState, useAccountId, useAuth } from '@/providers/auth';
import { useWalletEdits } from './use-wallet-edits';

vi.mock('@/api', async (original) => ({
  ...(await original<typeof import('@/api')>()),
  post: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ notices: { actionConfirmed: vi.fn(), actionFailed: vi.fn() } }));
vi.mock('@/providers/auth', () => ({ useAuth: vi.fn(), useAccountId: vi.fn() }));

const createWallet = vi.fn<(family: 'evm' | 'solana') => Promise<{ privyWalletId: string }>>();
const signedIn: AuthState = {
  status: 'signed-in',
  account: { id: 'account-1', name: 'Trader', handle: null, picture: null, address: null, method: 'wallet' },
  methods: [],
  link: vi.fn(),
  signOut: vi.fn(),
  createWallet,
  sign: vi.fn(),
  signChallenge: vi.fn(),
  exportKey: vi.fn(),
  demo: true,
};

type Edits = ReturnType<typeof useWalletEdits>;

function Harness({ onRender }: { onRender: (edits: Edits) => void }) {
  onRender(useWalletEdits());
  return null;
}

// Mount the hook once; its async callbacks can be exercised without a browser DOM.
function mount() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  let edits: Edits | undefined;
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Harness
        onRender={(rendered) => {
          edits = rendered;
        }}
      />
    </QueryClientProvider>,
  );
  if (!edits) throw new Error('the hook did not render');
  return { ...edits, invalidate };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(useAuth).mockReturnValue(signedIn);
  vi.mocked(useAccountId).mockReturnValue('account-1');
});

describe('wallet creation', () => {
  it.each(['evm', 'solana'] as const)(
    'shares an in-flight %s provider creation and retains its ID after registration failures',
    async (family) => {
      const provider = Promise.withResolvers<{ privyWalletId: string }>();
      createWallet.mockReturnValue(provider.promise);
      vi.mocked(post)
        .mockRejectedValueOnce(new Error('offline'))
        .mockRejectedValueOnce(new Error('still offline'))
        .mockResolvedValueOnce({ id: 'registered', name: 'Savings' });
      const edits = mount();

      const first = edits.create(family, 'Savings');
      const second = edits.create(family, 'Savings');
      expect(createWallet).toHaveBeenCalledExactlyOnceWith(family);
      expect(post).not.toHaveBeenCalled();

      provider.resolve({ privyWalletId: 'privy-shared' });
      expect(await Promise.all([first, second])).toEqual([null, null]);
      expect(await edits.create(family, 'Savings')).toBe('registered');
      expect(createWallet).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledTimes(3);
      for (const call of vi.mocked(post).mock.calls) {
        expect(call[1]).toMatchObject({ family, privyWalletId: 'privy-shared' });
        expect(call[3]).toEqual({ idempotencyKey: 'wallet-privy-shared' });
      }
    },
  );

  it('allows a retry after concurrent provider creation fails', async () => {
    const provider = Promise.withResolvers<{ privyWalletId: string }>();
    createWallet.mockReturnValueOnce(provider.promise).mockResolvedValueOnce({ privyWalletId: 'privy-retry' });
    vi.mocked(post).mockResolvedValue({ id: 'registered', name: 'Savings' });
    const edits = mount();

    const first = edits.create('evm', 'Savings');
    const second = edits.create('evm', 'Savings');
    expect(createWallet).toHaveBeenCalledTimes(1);
    provider.reject(new Error('cancelled'));
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(post).not.toHaveBeenCalled();
    expect(await edits.create('evm', 'Savings')).toBe('registered');
    expect(createWallet).toHaveBeenCalledTimes(2);
  });

  it.each(['evm', 'solana'] as const)(
    'retries %s registration with the same provider ID, then creates anew',
    async (family) => {
      const privyWalletId = 'privy-1';
      createWallet.mockResolvedValueOnce({ privyWalletId }).mockResolvedValueOnce({ privyWalletId: 'privy-2' });
      vi.mocked(post)
        .mockRejectedValueOnce(new Error('offline'))
        .mockRejectedValueOnce(new Error('still offline'))
        .mockResolvedValueOnce({ id: 'registered-1', name: 'Savings' })
        .mockResolvedValueOnce({ id: 'registered-2', name: 'Spending' });
      const edits = mount();

      expect(await edits.create(family, 'Savings')).toBeNull();
      expect(await edits.create(family, 'Savings')).toBeNull();
      expect(edits.invalidate).not.toHaveBeenCalled();
      expect(await edits.create(family, 'Savings')).toBe('registered-1');
      expect(createWallet).toHaveBeenCalledExactlyOnceWith(family);
      for (const call of vi.mocked(post).mock.calls) {
        expect(call).toEqual([
          '/v1/me/wallets',
          { family, name: 'Savings', privyWalletId, origin: 'created' },
          expect.anything(),
          { idempotencyKey: `wallet-${privyWalletId}` },
        ]);
      }
      expect(edits.invalidate).toHaveBeenCalledTimes(2);

      expect(await edits.create(family, 'Spending')).toBe('registered-2');
      expect(createWallet).toHaveBeenCalledTimes(2);
      expect(vi.mocked(post).mock.calls[3]?.[1]).toMatchObject({ privyWalletId: 'privy-2' });
    },
  );

  it('keeps failed registrations separate for EVM and Solana', async () => {
    createWallet
      .mockResolvedValueOnce({ privyWalletId: 'privy-evm' })
      .mockResolvedValueOnce({ privyWalletId: 'privy-solana' });
    vi.mocked(post)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ id: 'registered', name: 'Savings' });
    const edits = mount();

    expect(await edits.create('evm', 'Savings')).toBeNull();
    expect(await edits.create('solana', 'Savings')).toBe('registered');
    expect(await edits.create('evm', 'Savings')).toBe('registered');
    expect(createWallet.mock.calls).toEqual([['evm'], ['solana']]);
    expect(vi.mocked(post).mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ family: 'evm', privyWalletId: 'privy-evm' }),
      expect.objectContaining({ family: 'solana', privyWalletId: 'privy-solana' }),
      expect.objectContaining({ family: 'evm', privyWalletId: 'privy-evm' }),
    ]);
  });

  it('retries the provider when it failed before returning an ID', async () => {
    createWallet.mockRejectedValueOnce(new Error('cancelled')).mockResolvedValueOnce({ privyWalletId: 'privy-1' });
    vi.mocked(post).mockResolvedValue({ id: 'registered', name: 'Savings' });
    const edits = mount();

    expect(await edits.create('evm', 'Savings')).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(await edits.create('evm', 'Savings')).toBe('registered');
    expect(createWallet).toHaveBeenCalledTimes(2);
  });
});
