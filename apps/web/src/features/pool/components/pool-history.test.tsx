import type { Operation } from '@invictus/schemas';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { PoolHistory } from './pool-history';

const state = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
}));
vi.mock('@/features/actions/components/action-dialog', () => ({
  useSendSpec: () => () => {},
  ActionDialog: () => null,
}));
vi.mock('@/features/actions/hooks/use-operations', () => ({
  useBusy: () => null,
  useOperationList: () => ({ data: { items: state.items, asOf: 1_000 } }),
}));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-in' }) }));
vi.mock('@/providers/preferences', () => ({ usePreferences: () => DEFAULT_PREFERENCES }));
vi.mock('./explorer-link', () => ({
  useExplorer: () => null,
  ExplorerLink: ({ children }: { children: React.ReactNode }) => children,
}));

const pool = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true }).market[0];
if (!pool) throw new Error('The mock market is empty');
const order = (status: Operation['status']) =>
  ({
    id: 'order',
    kind: 'limit-order',
    status,
    summary: 'Limit buy',
    createdAt: 400,
    steps: [],
    order: { side: 'buy', atUsd: '90' },
  }) as unknown as Operation;
const show = (priceUsd: number | null) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <PoolHistory identity={pool.identity} orders market={{ priceUsd, marketCapUsd: null }} />
    </TooltipProvider>,
  );

describe('open orders', () => {
  beforeEach(() => {
    state.items = [order('confirmed')];
  });

  it('shows the target, how far it is and the cancel, and says it is open to a screen reader', () => {
    const html = show(100);
    expect(html).toContain('$90');
    expect(html).toContain('-10.0%');
    expect(html).toContain('<span class="sr-only">Open</span>');
    expect(html).toMatch(/<button[^>]*>Cancel</);
  });

  it('keeps a distance that is not known apart from zero', () => {
    const html = show(null);
    expect(html).not.toContain('0.0%');
    expect(html).toContain('—<span class="sr-only"> from now</span>');
  });

  it('shows the state of an order still on its way, which cannot be cancelled', () => {
    state.items = [order('pending')];
    const html = show(100);
    expect(html).toContain('Confirming');
    expect(html).not.toContain('Cancel');
  });

  it('says so when there is none', () => {
    state.items = [order('finalized')];
    expect(show(100)).toContain('No open orders');
  });
});
