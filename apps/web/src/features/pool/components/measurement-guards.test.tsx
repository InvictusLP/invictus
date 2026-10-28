import { type Measured, operationRequestSchema } from '@invictus/contracts';
import { createPoolIdentity, type PoolIdentityInput } from '@invictus/core';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ActionSpec } from '@/features/actions';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { depositBlocked, impactBlocked } from '../model/deposit-preview';
import { poolPath } from '../model/listed';
import { SecurityCard } from './security-card';
import { SwapPanel } from './swap-panel';

const state = vi.hoisted(() => ({
  send: vi.fn(),
  latest: vi.fn(),
  preferences: {} as typeof DEFAULT_PREFERENCES,
  quote: null as unknown,
  button: null as ComponentProps<typeof Button> | null,
}));
vi.mock('@/features/actions', () => ({ useSendSpec: () => state.send, useBusy: () => null, ActionDialog: () => null }));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-in' }) }));
vi.mock('@/providers/preferences', () => ({ usePreferences: () => state.preferences }));
vi.mock('../hooks/use-balances', () => ({
  useBalances: () => ({
    status: 'ready',
    wallet: 'Wallet 1',
    walletId: `evm:0x${'4'.repeat(40)}`,
    of: () => ({ amount: 100, priceUsd: 1 }),
  }),
}));
vi.mock('../hooks/use-token-list', () => ({ useTokenList: () => ({ data: { tokens: [] } }) }));
vi.mock('../hooks/use-swap-quote', () => ({
  useSwapQuote: () => ({ data: state.quote, latest: state.latest, refreshAt: null }),
}));
vi.mock('@/components/ui/button', async (original) => {
  const actual = await original<typeof import('@/components/ui/button')>();
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (props.variant === 'commit') state.button = props;
      return <actual.Button {...props} />;
    },
  };
});

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('The mock market is empty');
const identity = createPoolIdentity(first.identity as PoolIdentityInput);
const path = poolPath(identity);
const detail = runtime.request(path).body as ComponentProps<typeof SwapPanel>['detail'];
/** Ten whole tokens of the pool's quote token, in its base units. */
const tenQuote = (10n * 10n ** BigInt(first.quote.decimals)).toString();
const swap = runtime.request(`${path}/swap-quote?sell=quote&amount=${tenQuote}`).body as NonNullable<
  ReturnType<typeof import('../hooks/use-swap-quote').useSwapQuote>['data']
>;
const deposit = runtime.request(`${path}/zap-quote?amountQuote=${tenQuote}&range=full`).body as Parameters<
  typeof depositBlocked
>[0];
const exactFee = (value: string) => ({ status: 'exact', value, observedAt: BUILD_EPOCH }) as const;
const nonExact: Measured<string>[] = [
  { status: 'stale', value: '0.01', observedAt: BUILD_EPOCH },
  { status: 'provisional', value: '0.01', observedAt: BUILD_EPOCH, source: 'single-feed' },
  {
    status: 'disputed',
    values: [
      { value: '0.01', source: 'a' },
      { value: '10', source: 'b' },
    ],
    observedAt: BUILD_EPOCH,
  },
  { status: 'unavailable', reason: 'Not read' },
];
const withFee = (fee: unknown) =>
  ({ ...swap, priceImpactPercent: exactFee('0'), fees: { ...swap.fees, networkUsd: fee } }) as typeof swap;
const showSwap = () =>
  renderToStaticMarkup(
    <TooltipProvider>
      <SwapPanel identity={identity} detail={detail} draft={{ pay: null, receive: null, amount: '1' }} />
    </TooltipProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  state.preferences = { ...DEFAULT_PREFERENCES, confirmTransactions: false };
  state.quote = withFee(exactFee('1'));
  state.button = null;
});

describe('gas limits', () => {
  it.each(nonExact)('blocks a $status network fee in both forms when the limit is on', (fee) => {
    const quote = { ...deposit, swap: null, fees: { ...deposit.fees, networkUsd: fee } } as typeof deposit;
    expect(depositBlocked(quote, state.preferences)).toContain('network fee is not exact');
    state.quote = withFee(fee);
    expect(showSwap()).toContain('network fee is not exact');
    expect(state.button?.disabled).toBe(true);
    state.preferences.maxGasUsd = 'off';
    expect(depositBlocked(quote, state.preferences)).toBeNull();
    showSwap();
    expect(state.button?.disabled).toBe(false);
  });

  it('preserves the over-limit message and allows exact fees at the limit', () => {
    {
      const fee = exactFee('5');
      const quote = { ...deposit, swap: null, fees: { ...deposit.fees, networkUsd: fee } } as typeof deposit;
      expect(depositBlocked(quote, state.preferences)).toBeNull();
      state.quote = withFee(fee);
      showSwap();
      expect(state.button?.disabled).toBe(false);
      const high = { ...fee, value: '6' };
      expect(
        depositBlocked({ ...quote, fees: { ...quote.fees, networkUsd: high } } as typeof deposit, state.preferences),
      ).toBe('The network fee of $6.00 is above your limit of $5 (Settings, Gas)');
      state.quote = withFee(high);
      expect(showSwap()).toContain('The network fee of $6.00 is above your limit of $5 (Settings, Gas)');
      expect(state.button?.disabled).toBe(true);
    }
  });

  it.each([...nonExact, exactFee('6')])('does not dispatch a fresh blocked quote ($status)', async (fee) => {
    state.latest.mockResolvedValue(withFee(fee));
    showSwap();
    expect(state.button?.disabled).toBe(false);
    state.button?.onClick?.({} as never);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.latest).toHaveBeenCalledOnce();
    expect(state.send).not.toHaveBeenCalled();
  });

  it('dispatches an exact fresh quote when review is off', async () => {
    const fresh = withFee(exactFee('2'));
    state.latest.mockResolvedValue(fresh);
    showSwap();
    state.button?.onClick?.({} as never);
    await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
    const spec = state.send.mock.calls[0]?.[0] as ActionSpec;
    expect(spec.blocked?.({})).toBeNull();
    expect(spec.rows({})).toContainEqual({ label: 'Price impact', value: '0%' });
    // What leaves is the contract's swap request: the quoted tokens, the amount in base units, from the wallet.
    const request = operationRequestSchema.parse(spec.operation({}));
    expect(request).toMatchObject({
      kind: 'swap',
      wallet: `evm:0x${'4'.repeat(40)}`,
      amount: expect.stringMatching(/^\d+$/),
    });
  });
});

describe('price impact', () => {
  it.each(nonExact)('blocks a $status impact whatever the limit', (impact) => {
    expect(impactBlocked(impact, '100')).toBe('The price impact is not measured, so the swap cannot be checked');
    state.quote = { ...withFee(exactFee('1')), priceImpactPercent: impact };
    expect(showSwap()).toContain('price impact is not measured');
    expect(state.button?.disabled).toBe(true);
  });

  it('blocks a deposit whose swap impact is not exact, and never one without a swap', () => {
    const base = { ...deposit, fees: { ...deposit.fees, networkUsd: exactFee('1') } } as typeof deposit;
    expect(depositBlocked({ ...base, swap: null }, state.preferences)).toBeNull();
    const swapped = base.swap ?? {
      from: base.deposit.quote,
      to: [base.deposit.base],
      priceImpactPercent: exactFee('0'),
      routes: 1,
      savedUsd: exactFee('0'),
      route: swap.route,
    };
    const unmeasured = { ...swapped, priceImpactPercent: { status: 'unavailable', reason: 'Not read' } } as const;
    expect(depositBlocked({ ...base, swap: unmeasured }, state.preferences)).toContain('price impact is not measured');
    expect(
      depositBlocked({ ...base, swap: { ...swapped, priceImpactPercent: exactFee('9') } }, state.preferences),
    ).toBe(
      `The swap moves the price 9.00%, above your limit of ${state.preferences.priceImpactPercent}% (Settings, Trading)`,
    );
  });
});

describe('security card', () => {
  const value = {
    source: 'goplus',
    checks: [{ check: 'honeypot', risk: 'none' }],
    buyTaxPercent: { status: 'exact', value: '1', observedAt: BUILD_EPOCH },
    sellTaxPercent: { status: 'unavailable', reason: 'not-applicable' },
    holders: null,
    topHoldersPercent: null,
    lockedLiquidityPercent: null,
  } as const;
  const show = (security: ComponentProps<typeof SecurityCard>['security']) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <SecurityCard security={security} />
      </TooltipProvider>,
    );
  it('hides provisional checks and taxes and identifies their state and source', () => {
    const html = show({
      status: 'provisional',
      source: 'single-feed',
      value: { ...value, checks: [...value.checks] },
      observedAt: BUILD_EPOCH,
    });
    expect(html).toContain('provisional (single-feed)');
    expect(html).not.toContain('Honeypot');
    expect(html).not.toContain('Buy tax');
    expect(html).not.toContain('GoPlus did not answer');
  });
  it('keeps answered checks and missing-answer messages', () => {
    expect(
      show({ status: 'exact', value: { ...value, checks: [...value.checks] }, observedAt: BUILD_EPOCH }),
    ).toContain('Honeypot');
    expect(show({ status: 'unavailable', reason: 'Not supported' })).toContain('Not supported');
  });
  it('leaves out a tax the chain does not have, and never writes an unread one as nothing', () => {
    const exact = (sellTaxPercent: (typeof value)['sellTaxPercent'] | { status: 'unavailable'; reason: 'unread' }) =>
      show({
        status: 'exact',
        value: { ...value, checks: [...value.checks], sellTaxPercent },
        observedAt: BUILD_EPOCH,
      });
    const html = exact(value.sellTaxPercent);
    expect(html).toContain('Buy tax');
    expect(html).toContain('1%');
    expect(html).not.toContain('Sell tax');
    expect(exact({ status: 'unavailable', reason: 'unread' })).toContain('Sell tax');
  });
});
