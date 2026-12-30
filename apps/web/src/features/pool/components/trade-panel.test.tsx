import type { PoolDetail } from '@invictus/schemas';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { poolPath } from '../model/listed';
import { TradePanel } from './trade-panel';

const state = vi.hoisted(() => ({ button: null as ComponentProps<typeof Button> | null, query: undefined as unknown }));
vi.mock('@/features/actions/components/action-dialog', () => ({
  useSendSpec: () => vi.fn(),
  ActionDialog: () => null,
}));
vi.mock('@/features/actions/hooks/use-operations', () => ({ useBusy: () => null }));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-out', signIn: vi.fn() }) }));
vi.mock('@/providers/preferences', () => ({ usePreferences: () => DEFAULT_PREFERENCES }));
vi.mock('../hooks/use-balances', () => ({
  useBalances: () => ({ status: 'none', wallet: null, walletId: null, of: () => null }),
}));
vi.mock('../hooks/use-pool', () => ({ useDepth: () => ({ isPending: true }) }));
vi.mock('../hooks/use-quote', () => ({ useLivePrice: () => null }));
vi.mock('../hooks/use-zap-quote', () => ({
  useZapQuote: (_identity: unknown, query: unknown) => {
    state.query = query;
    return { idle: true, isPending: true };
  },
}));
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

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market[0];
if (!pool) throw new Error('The mock market is empty');
const detail = runtime.request(poolPath(pool.identity)).body as PoolDetail;
const show = (deposit: PoolDetail['actions']['deposit']) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <TradePanel
        identity={pool.identity}
        detail={{ ...detail, actions: { ...detail.actions, deposit } }}
        liquidityRevision={null}
        zapAmount={null}
        range={null}
        onRange={() => {}}
      />
    </TooltipProvider>,
  );
const closed = () => {
  expect(state.button?.children).toContain('Deposits are closed');
  expect(state.button?.disabled).toBe(true);
  expect(state.query).toBeNull();
};

beforeEach(() => {
  state.button = null;
  state.query = undefined;
});

it.each(['turned off for this deployment', 'not turned on for this deployment yet'])(
  'says once that deposits are closed, without the words of the operator: %s',
  (reason) => {
    const html = show({ enabled: false, reason });
    closed();
    expect(html.match(/Deposits are closed/g)).toHaveLength(1);
    expect(html).not.toContain('deployment');
    expect(html).not.toContain('role="alert"');
  },
);

it('keeps any other reason in sight', () => {
  const html = show({ enabled: false, reason: 'The network is paused' });
  closed();
  expect(html).toMatch(/role="alert"[^>]*>The network is paused</);
});

it('offers the sign-in when deposits are open', () => {
  expect(show({ enabled: true })).not.toContain('Deposits are closed');
  expect(state.button?.disabled).toBe(false);
});
