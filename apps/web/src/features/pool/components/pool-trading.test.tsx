import { poolDetailSchema } from '@invictus/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { poolPath } from '../model/listed';
import { TokenTab } from './pool-trading';

// Expose tooltip content in server-rendered markup so the attributed source can be checked.
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ content, children }: { content: string; children: React.ReactNode }) => (
    <span title={content}>{children}</span>
  ),
}));

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('The mock market is empty');
const detail = poolDetailSchema.parse(runtime.request(poolPath(first.identity)).body);
const stats = { data: undefined, isPending: true, isError: false, error: null, refetch: () => {} };
const security = {
  checks: [],
  buyTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
  sellTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
  holders: { source: 'rugcheck', value: 1200 },
  topHoldersPercent: { source: 'geckoterminal', value: '12.5' },
  lockedLiquidityPercent: null,
} as const;

describe('holder figures', () => {
  it('attributes provisional figures to each figure source', () => {
    const html = renderToStaticMarkup(
      <TokenTab
        detail={{
          ...detail,
          security: {
            status: 'provisional',
            value: { ...security, checks: [] },
            observedAt: BUILD_EPOCH,
            source: 'feed',
          },
        }}
        stats={stats}
      />,
    );
    expect(html).toMatch(/title="From rugcheck only, not yet confirmed"><span class="[^"]*">1,200/);
    expect(html).toMatch(/title="From geckoterminal only, not yet confirmed"><span class="[^"]*">12\.5%/);
    expect(html).not.toContain('From feed only, not yet confirmed');
  });

  it('gives a provider-neutral reason when holder figures are missing', () => {
    const html = renderToStaticMarkup(
      <TokenTab
        detail={{
          ...detail,
          security: {
            status: 'exact',
            value: { ...security, checks: [], holders: null, topHoldersPercent: null },
            observedAt: BUILD_EPOCH,
          },
        }}
        stats={stats}
      />,
    );
    expect(html.match(/Unavailable: This figure was not provided\./g)).toHaveLength(2);
    expect(html).not.toContain('GoPlus did not give this figure');
  });
});
