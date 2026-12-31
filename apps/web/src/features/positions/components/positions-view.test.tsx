import { positionListSchema } from '@invictus/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { PositionsView } from './positions-view';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const list = positionListSchema.parse(runtime.request('/v1/me/positions').body);

const answers = vi.hoisted(() => ({ data: null as unknown }));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-in' }), useAccountId: () => 'account-1' }));
vi.mock('../hooks/use-positions', () => ({
  usePositions: () => ({ data: answers.data, isPending: false, isError: false, error: null, refetch: () => {} }),
}));

const show = (positions: typeof list.positions, pending: number, search = '') => {
  answers.data = { ...list, positions, pending };
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <NuqsTestingAdapter searchParams={search}>
        <TooltipProvider>
          <PositionsView />
        </TooltipProvider>
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  );
  return {
    rows: html.split('<li').length - 1,
    text: html
      .replace(/<[^>]*>/g, ' ')
      .replaceAll('&#x27;', "'")
      .replace(/\s+/g, ' '),
  };
};

it('lists what is read and counts what is not, under any filter', () => {
  const whole = show(list.positions, 0);
  expect(whole.text).not.toContain('confirmed yet');
  const some = show(list.positions, 1);
  expect(some.rows).toBe(whole.rows);
  expect(some.text).toContain("1 position across your wallets can't be confirmed yet");
  for (const state of ['in-range', 'near-edge', 'out-of-range'])
    expect(show(list.positions, 2, `?state=${state}`).text).toContain(
      "2 positions across your wallets can't be confirmed yet",
    );
});

it("never says there are no positions while one can't be confirmed", () => {
  const only = show([], 1).text;
  expect(only).toContain("1 position across your wallets can't be confirmed yet");
  expect(only).not.toContain('No open positions');
  expect(show([], 0).text).toContain('No open positions');
});
