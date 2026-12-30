import { type Measured, operationRequestSchema } from '@invictus/schemas';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ActionSpec } from '@/features/actions/components/action-dialog';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { depositBlocked, depositPreview, impactBlocked } from '../model/deposit-preview';
import { poolPath } from '../model/listed';
import { TradeFooter } from './deposit-fields';
import { QuoteView } from './quote-view';
import { RouteCard } from './route-card';
import { SecurityCard } from './security-card';
import { fromPool, SwapPanel } from './swap-panel';

const state = vi.hoisted(() => ({
  send: vi.fn(),
  latest: vi.fn(),
  preferences: {} as typeof DEFAULT_PREFERENCES,
  quote: null as unknown,
  error: null as unknown,
  query: null as unknown,
  button: null as ComponentProps<typeof Button> | null,
}));
vi.mock('@/features/actions/components/action-dialog', () => ({
  useSendSpec: () => state.send,
  ActionDialog: () => null,
}));
vi.mock('@/features/actions/hooks/use-operations', () => ({ useBusy: () => null }));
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
  useSwapQuote: (_identity: unknown, query: unknown) => {
    state.query = query;
    return { data: state.quote, error: state.error, latest: state.latest, refreshAt: null };
  },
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
const identity = first.identity;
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
const showSwap = (amount = '1') =>
  renderToStaticMarkup(
    <TooltipProvider>
      <SwapPanel
        identity={identity}
        detail={detail}
        draft={{ pay: fromPool(detail.pool.quote, 1), receive: null, amount }}
      />
    </TooltipProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  state.preferences = { ...DEFAULT_PREFERENCES, confirmTransactions: false };
  state.quote = withFee(exactFee('1'));
  state.error = null;
  state.button = null;
  state.query = null;
});

describe('unsendable swap amounts', () => {
  const decimals = detail.pool.quote.decimals;
  const tooSmall = `0.${'0'.repeat(decimals)}1`;

  it.each([tooSmall, '1e-7', '1.', 'invalid', '0', ''])('does not wait for a quote for "%s"', (amount) => {
    state.quote = undefined;
    const html = showSwap(amount);
    expect(state.query).toBeNull();
    expect(state.button?.children).toContain('Enter an amount');
    expect(state.button?.disabled).toBe(true);
    expect(html).not.toContain('aria-label="Best route"');
    if (amount) expect(html).toContain('<span class="text-neg">Enter an amount</span>');
    else expect(html).not.toContain('<span class="text-neg">Enter an amount</span>');
  });

  it('hides a retained quote and cannot send it for an amount below one base unit', async () => {
    const html = showSwap(tooSmall);
    expect(html).not.toContain('Least received');
    state.button?.onClick?.({} as never);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.latest).not.toHaveBeenCalled();
    expect(state.send).not.toHaveBeenCalled();
  });

  it('quotes the smallest sendable amount', () => {
    showSwap(`0.${'0'.repeat(decimals - 1)}1`);
    expect(state.query).toMatchObject({ amount: '1' });
    expect(state.button?.children).toContain('Swap');
    expect(state.button?.disabled).toBe(false);
  });
});

describe('USD totals', () => {
  it('adds swap fees before rounding to cents', async () => {
    const fresh = {
      ...withFee(exactFee('0.1')),
      fees: { ...swap.fees, networkUsd: exactFee('0.1'), swapFeeUsd: exactFee('0.345') },
    };
    state.latest.mockResolvedValue(fresh);
    showSwap();
    state.button?.onClick?.({} as never);
    await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
    const spec = state.send.mock.calls[0]?.[0] as ActionSpec;
    expect(spec.rows({})).toContainEqual({ label: 'Fees', value: '$0.45' });
  });

  it.each([
    { network: exactFee('0.1'), platform: exactFee('0.345'), expected: '$0.45' },
    { network: exactFee('9007199254740992.01'), platform: exactFee('0.02'), expected: '$9,007,199,254,740,992.03' },
    { network: nonExact[3], platform: exactFee('1'), expected: 'Unknown' },
  ])('preserves the deposit preview total: $expected', ({ network, platform, expected }) => {
    const quote = {
      ...deposit,
      fees: { ...deposit.fees, networkUsd: network, platformOpenUsd: platform },
    } as typeof deposit;
    const spec = depositPreview(detail.pool, quote, null, state.preferences, '$10', false, null);
    expect(spec.rows({})).toContainEqual({ label: 'Cost to open', value: expected });
  });

  it('preserves large deposit totals and fee rounding in the quote view', () => {
    const quote = {
      ...deposit,
      pays: [
        { ...deposit.deposit.base, valueUsd: exactFee('9007199254740992.01') },
        { ...deposit.deposit.quote, valueUsd: exactFee('0.02') },
      ],
      fees: { ...deposit.fees, networkUsd: exactFee('0.1'), platformOpenUsd: exactFee('0.345') },
    };
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <QuoteView
          quote={quote}
          pending={false}
          updating={false}
          paused={false}
          expired={false}
          refreshAt={null}
          error={null}
          problem={null}
          onRetry={() => {}}
          onRefresh={() => {}}
        />
      </TooltipProvider>,
    );
    expect(html).toContain('$9,007,199,254,740,992.03');
    expect(html).toContain('<span class="num font-medium text-white">$0.45</span>');
  });
});

describe('terms of a quote', () => {
  const terms = ['Least received', 'Slippage', 'Price impact', 'Swap fee', 'Network fee'];

  it('shows every term of a swap with nothing to open', () => {
    state.quote = { ...withFee(exactFee('1')), slippagePercent: '0.5', slippageAuto: true };
    const html = showSwap();
    for (const term of terms) expect(html).toContain(term);
    expect(html).toMatch(/0\.5%<span[^>]*> auto</);
    expect(html).not.toContain('aria-expanded');
  });

  it('says that a quote failed, on the button too, and offers another try', () => {
    state.quote = undefined;
    state.error = new Error('down');
    const html = showSwap();
    expect(state.button?.children).toContain('No quote');
    expect(state.button?.disabled).toBe(true);
    expect(html).toMatch(/role="alert"/);
  });

  it('keeps an unmeasured price impact and a missing fee apart from zero in a deposit', () => {
    const base = { from: deposit.deposit.quote, to: [deposit.deposit.base], routes: 1, savedUsd: exactFee('0') };
    const quote = {
      ...deposit,
      swap: { ...base, route: swap.route, priceImpactPercent: nonExact[3] },
      fees: { ...deposit.fees, networkUsd: nonExact[3] },
    } as typeof deposit;
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <QuoteView
          quote={quote}
          pending={false}
          updating={false}
          paused={false}
          expired={false}
          refreshAt={null}
          error={null}
          problem={null}
          onRetry={() => {}}
          onRefresh={() => {}}
        />
      </TooltipProvider>,
    );
    for (const term of [...terms, 'Balancing swap', 'Platform fee', 'Cost to open']) expect(html).toContain(term);
    expect(html.match(/Unavailable: Not read/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('<span class="num font-medium text-white">—</span>');
  });
});

describe('platform fee of a deposit', () => {
  const show = (valueUsd: Measured<string>, platformFeeUsd: Measured<string>, discounted = false) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <QuoteView
          quote={{
            ...deposit,
            pays: [{ ...deposit.deposit.base, valueUsd }],
            fees: {
              ...deposit.fees,
              platformFeePercent: '0.10',
              platformFeeUsd,
              platformDiscountUsd: exactFee(discounted ? '0.01' : '0'),
              platformOpenUsd: discounted ? exactFee('0.09') : platformFeeUsd,
            },
          }}
          pending={false}
          updating={false}
          paused={false}
          expired={false}
          refreshAt={null}
          error={null}
          problem={null}
          onRetry={() => {}}
          onRefresh={() => {}}
        />
      </TooltipProvider>,
    );

  it('shows the minimum in the row before a referral discount', () => {
    expect(show(exactFee('37'), exactFee('0.1'))).toMatch(/Platform fee \(min\).*?>\$0\.10</);
    const discounted = show(exactFee('37'), exactFee('0.10'), true);
    expect(discounted).toMatch(/Platform fee \(min\).*?<s [^>]*>\$0\.10<\/s>\$0\.09/);
    expect(discounted).toContain('−$0.01');
  });

  it('uses the rate at the boundary and above, even if the fee rounds to ten cents', () => {
    expect(show(exactFee('99.9999999999999999'), exactFee('0.10'))).toContain('Platform fee (min)');
    expect(show(exactFee('100'), exactFee('0.10'))).toContain('Platform fee, 0.10%');
    expect(show(exactFee('101'), exactFee('0.10'))).toContain('Platform fee, 0.10%');
    expect(show(exactFee('250'), exactFee('0.25'))).toContain('Platform fee, 0.10%');
  });

  it('does not infer a minimum from a different fee or an uncertain amount', () => {
    expect(show(exactFee('37'), exactFee('0.05'))).toContain('Platform fee, 0.10%');
    for (const unknown of nonExact) {
      expect(show(unknown, exactFee('0.10'))).not.toContain('Platform fee (min)');
      expect(show(exactFee('37'), unknown)).not.toContain('Platform fee (min)');
    }
  });
});

describe('route of a quote', () => {
  const compared = (receives: (string | null)[]) => ({
    ...swap.route,
    compared: receives.map((units) => ({ source: swap.route.source, receives: units, feePercent: '0' })),
  });

  it('counts only the sources that gave an offer', () => {
    const show = (receives: (string | null)[]) =>
      renderToStaticMarkup(<RouteCard route={compared(receives)} savedUsd={null} scanning={false} />);
    expect(show(['3', '2', null])).toContain('best of 2');
    expect(show(['3', null, null])).not.toContain('best of');
  });

  it('does not show what the last quote saved while a new one is asked', () => {
    const show = (scanning: boolean) =>
      renderToStaticMarkup(<RouteCard route={swap.route} savedUsd="0.12" scanning={scanning} />);
    expect(show(false)).toContain('$0.12');
    expect(show(true)).not.toContain('$0.12');
  });
});

describe('foot of the trade panel', () => {
  it.each(['named', 'quiet'] as const)('keeps a %s button in reach but gives it nothing to run', (busy) => {
    renderToStaticMarkup(<TradeFooter action={{ label: 'Sending', run: () => {}, disabled: true, busy }} />);
    expect(state.button).toMatchObject({ disabled: false, 'aria-disabled': true, 'aria-busy': true });
    expect(state.button?.onClick).toBeUndefined();
  });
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
    checks: [{ check: 'honeypot', risk: 'none', source: 'goplus' }],
    buyTaxPercent: { source: 'goplus', value: { status: 'exact', value: '1', observedAt: BUILD_EPOCH } },
    sellTaxPercent: { source: null, value: { status: 'unavailable', reason: 'not-applicable' } },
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
    const exact = (
      sellTaxPercent:
        | (typeof value)['sellTaxPercent']
        | { source: null; value: { status: 'unavailable'; reason: 'unread' } },
    ) =>
      show({
        status: 'exact',
        value: { ...value, checks: [...value.checks], sellTaxPercent },
        observedAt: BUILD_EPOCH,
      });
    const html = exact(value.sellTaxPercent);
    expect(html).toContain('Buy tax');
    expect(html).toContain('1%');
    expect(html).not.toContain('Sell tax');
    expect(exact({ source: null, value: { status: 'unavailable', reason: 'unread' } })).toContain('Sell tax');
  });
});
