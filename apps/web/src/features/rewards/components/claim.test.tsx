import { claimSchema, rewardsSchema } from '@invictus/contracts';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { post } from '@/api';
import { ApiError } from '@/api/errors';
import type { Button } from '@/components/ui/button';
import { notices } from '@/components/ui/toast';
import { shortAddress } from '@/lib/format';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { PAYOUT_CHAIN } from '../../../../mocks/handlers/rewards';
import { createMockRuntime } from '../../../../mocks/runtime';
import { ClaimCard } from './claim';

const state = vi.hoisted(() => ({
  button: null as ComponentProps<typeof Button> | null,
  invalidateQueries: vi.fn(),
}));
vi.mock('@/api', async (original) => ({ ...(await original<typeof import('@/api')>()), post: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => state }));
vi.mock('@/providers/auth', () => ({ useAccountId: () => 'account-1' }));
vi.mock('@/features/portfolio/components/values', () => ({ useHidden: () => ({ mask: (value: string) => value }) }));
vi.mock('@/features/portfolio/hooks/use-portfolio', () => ({
  useWallets: () => ({ data: { wallets: [{ family: 'solana', address: 'first-solana-wallet' }] } }),
}));
vi.mock('@/components/ui/toast', () => ({
  notices: { actionPending: vi.fn(), actionConfirmed: vi.fn(), actionFailed: vi.fn() },
}));
vi.mock('@/components/ui/button', () => ({
  Button: (props: ComponentProps<typeof Button>) => {
    state.button = props;
    return <button type="button">{props.children}</button>;
  },
}));

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const data = rewardsSchema.parse(runtime.request('/v1/me/rewards').body);
const made = claimSchema.parse(
  runtime.request('/v1/me/rewards/claims', {
    method: 'POST',
    body: { chain: PAYOUT_CHAIN },
    idempotencyKey: 'claim-fixture',
  }).body,
);
const show = () => renderToStaticMarkup(<ClaimCard data={data} />);
const click = async () => {
  expect(state.button?.onClick).toBeTypeOf('function');
  state.button?.onClick?.({} as never);
  await new Promise<void>((resolve) => setImmediate(resolve));
};
const keyAt = (index: number) => vi.mocked(post).mock.calls[index]?.[3]?.idempotencyKey;

beforeEach(() => {
  vi.resetAllMocks();
  state.button = null;
  vi.mocked(post).mockResolvedValue(made);
});

describe('ClaimCard', () => {
  it('shows the payout chain before claiming and the API-selected wallet after success', async () => {
    const html = show();
    expect(html).toContain('Paid on Solana');
    expect(html).not.toContain(shortAddress('first-solana-wallet'));
    await click();
    expect(notices.actionConfirmed).toHaveBeenCalledWith(
      'Claimed $59.65, payout pending',
      keyAt(0),
      `On Solana to ${shortAddress(made.wallet)}`,
    );
    expect(state.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me', 'account-1', 'rewards'] });
  });

  it.each([
    new ApiError('network'),
    new ApiError('server'),
    new ApiError('rate-limited'),
    new ApiError('invalid-answer'),
    new Error('Unexpected request failure'),
  ])('retains the key after $message and clears it after success', async (cause) => {
    vi.mocked(post).mockRejectedValueOnce(cause);
    show();
    await click();
    expect(notices.actionFailed).toHaveBeenCalledOnce();
    await click();
    expect(keyAt(0)).toMatch(/^claim-/);
    expect(keyAt(1)).toBe(keyAt(0));
    expect(notices.actionConfirmed).toHaveBeenCalledOnce();
    await click();
    expect(keyAt(2)).not.toBe(keyAt(1));
  });

  it('clears the key after an explicit rejection', async () => {
    vi.mocked(post).mockRejectedValueOnce(new ApiError('rejected', { status: 409 }));
    show();
    await click();
    expect(notices.actionFailed).toHaveBeenCalledOnce();
    await click();
    expect(keyAt(0)).toMatch(/^claim-/);
    expect(keyAt(1)).not.toBe(keyAt(0));
    expect(notices.actionConfirmed).toHaveBeenCalledOnce();
  });
});
