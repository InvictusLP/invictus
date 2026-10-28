// The swap panel still takes the web's own pool identity until the pool domain moves to @invictus/core.

import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ActionSpec } from '@/features/actions';
import { createPoolIdentity, type PoolIdentityInput } from '@/internal/core';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { depositBlocked } from '../model/deposit-preview';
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
  useBalances: () => ({ status: 'ready', of: () => ({ amount: 100, priceUsd: 1 }) }),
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
const swap = runtime.request(`${path}/swap-quote?side=buy&amount=10`).body as NonNullable<
  ReturnType<typeof import('../hooks/use-swap-quote').useSwapQuote>['data']
>;
const deposit = runtime.request(`${path}/zap-quote?amountQuote=1000000&range=full`).body as Parameters<
  typeof depositBlocked
>[0];
const legacyFee = (value: string) => ({ status: 'ok', value, observedAt: BUILD_EPOCH }) as const;
const nonExact = [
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
  { status: 'unknown' },
] as const;
// The current mock schemas still name the legacy states; exercise contract states at the component boundary too.
const withFee = (fee: unknown) =>
  ({ ...swap, priceImpactPercent: '0', fees: { ...swap.fees, networkUsd: fee } }) as typeof swap;
const showSwap = () =>
  renderToStaticMarkup(
    <TooltipProvider>
      <SwapPanel identity={identity} detail={detail} draft={{ pay: null, receive: null, amount: '1' }} />
    </TooltipProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  state.preferences = { ...DEFAULT_PREFERENCES, confirmTransactions: false };
  state.quote = withFee(legacyFee('1'));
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
    for (const status of ['ok', 'exact'] as const) {
      const fee = { status, value: '5', observedAt: BUILD_EPOCH };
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

  it.each([...nonExact, legacyFee('6')])('does not dispatch a fresh blocked quote ($status)', async (fee) => {
    state.latest.mockResolvedValue(withFee(fee));
    showSwap();
    expect(state.button?.disabled).toBe(false);
    state.button?.onClick?.({} as never);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.latest).toHaveBeenCalledOnce();
    expect(state.send).not.toHaveBeenCalled();
  });

  it('dispatches an exact fresh quote when review is off', async () => {
    const fresh = withFee(legacyFee('2'));
    state.latest.mockResolvedValue(fresh);
    showSwap();
    state.button?.onClick?.({} as never);
    await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
    const spec = state.send.mock.calls[0]?.[0] as ActionSpec;
    expect(spec.blocked?.({})).toBeNull();
    expect(spec.rows({})).toContainEqual({ label: 'Price impact', value: '0%' });
  });
});

describe('security card', () => {
  const value = {
    source: 'goplus',
    checks: [{ check: 'honeypot', risk: 'none' }],
    buyTaxPercent: '1',
    sellTaxPercent: null,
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
    expect(show({ status: 'ok', value: { ...value, checks: [...value.checks] }, observedAt: BUILD_EPOCH })).toContain(
      'Honeypot',
    );
    expect(show({ status: 'unknown' })).toContain('GoPlus did not answer');
    expect(show({ status: 'unavailable', reason: 'Not supported' })).toContain('Not supported');
  });
});
