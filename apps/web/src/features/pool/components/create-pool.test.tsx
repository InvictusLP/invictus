import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Button } from '@/components/ui/button';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { recipesOf } from '../model/create-pool';
import { CreatePoolSteps } from './create-pool';

const state = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  send: vi.fn(),
  button: null as ComponentProps<typeof Button> | null,
  wallet: 'evm:0xwallet' as string | null,
}));
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(state.index < state.values.length ? state.values[state.index++] : initial),
  };
});
vi.mock('@/features/actions/components/action-dialog', () => ({
  useSendSpec: () => state.send,
  ActionDialog: () => null,
}));
vi.mock('@/features/actions/hooks/use-operations', () => ({ useBusy: () => null }));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-in' }) }));
vi.mock('@/providers/preferences', () => ({
  usePreferences: () => ({ ...DEFAULT_PREFERENCES, confirmTransactions: false }),
}));
vi.mock('../hooks/use-balances', () => ({ useBalances: () => ({ walletId: state.wallet }) }));
vi.mock('../hooks/use-token-list', () => ({ useTokenList: () => ({ data: { tokens: [] } }) }));
vi.mock('@/components/ui/tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/ui/button', async (original) => {
  const actual = await original<typeof import('@/components/ui/button')>();
  return {
    ...actual,
    Button: (props: ComponentProps<typeof Button>) => {
      if (props.variant === 'commit') state.button = props;
      return <actual.Button {...props} />;
    },
  };
});

const recipe = recipesOf('eip155:8453').find((item) => item.protocol === 'uniswap' && item.variant === 'v3');
if (!recipe) throw new Error('no uniswap v3 recipe');
const token = { symbol: 'BASE', name: 'Base', address: `0x${'3'.repeat(40)}`, logo: null, decimals: 6, usd: 1 };
const onSent = vi.fn();
const show = () => {
  state.index = 0;
  return renderToStaticMarkup(
    <CreatePoolSteps
      origin={{
        chain: 'eip155:8453',
        base: token,
        quote: { ...token, symbol: 'QUOTE', address: `0x${'4'.repeat(40)}` },
        known: [],
      }}
      onReview={vi.fn()}
      onSent={onSent}
    />,
  );
};
beforeEach(() => {
  vi.clearAllMocks();
  state.wallet = 'evm:0xwallet';
  // Initial values for quote, recipe, fee, optional controls, price, deposits, hook, fee collection and start.
  state.values = [
    null,
    recipe,
    recipe.fees[0],
    false,
    false,
    '',
    '',
    null,
    null,
    '2',
    '',
    '',
    '',
    false,
    'both',
    'now',
    '',
  ];
  state.send.mockResolvedValue('op-created');
});

it.each(['unsupported', 'wallet', 'amount'])('disables an unsendable pool request: %s', (problem) => {
  if (problem === 'unsupported') state.values[13] = true;
  if (problem === 'wallet') state.wallet = null;
  if (problem === 'amount') state.values[10] = '1.0000001';
  const reason =
    problem === 'unsupported'
      ? 'This choice of the version is not in the API yet'
      : problem === 'wallet'
        ? 'There is no wallet of this chain to create the pool from'
        : 'An amount is digits with one point';
  expect(show()).toContain(reason);
  expect(state.button?.disabled).toBe(true);
  expect(state.button?.onClick).toBeUndefined();
  expect(state.send).not.toHaveBeenCalled();
  expect(onSent).not.toHaveBeenCalled();
});

it.each([null, 'op-created'])('closes only after a successful start: %s', async (id) => {
  state.send.mockResolvedValue(id);
  show();
  expect(state.button?.disabled).toBe(false);
  state.button?.onClick?.({} as never);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(state.send).toHaveBeenCalledOnce();
  expect(onSent).toHaveBeenCalledTimes(id === null ? 0 : 1);
});
