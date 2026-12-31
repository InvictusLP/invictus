import {
  portfolioCalendarSchema,
  portfolioPerformanceSchema,
  portfolioSummarySchema,
  type WalletList,
  walletListSchema,
} from '@invictus/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { CalendarTab } from './calendar-tab';
import { PerformanceTab } from './performance-tab';
import { SimpleTable } from './simple-table';
import { SummaryTab } from './summary-tab';
import { WalletsTab } from './wallets-tab';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const read = (path: string) => runtime.request(path).body;
const summary = portfolioSummarySchema.parse(read('/v1/me/portfolio/summary?period=30d'));
const performance = portfolioPerformanceSchema.parse(
  read('/v1/me/portfolio/performance?period=30d&group=position&limit=25'),
);
const calendar = portfolioCalendarSchema.parse(read('/v1/me/portfolio/calendar'));
const list = walletListSchema.parse(read('/v1/me/wallets'));

const answers = vi.hoisted(() => ({ wallets: null as unknown, summary: null as unknown }));
const answer = (data: unknown) => ({ data, isPending: false, isError: false, error: null, refetch: () => {} });
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-in' }), useAccountId: () => 'account-1' }));
vi.mock('../hooks/use-portfolio', async (original) => ({
  ...(await original<typeof import('../hooks/use-portfolio')>()),
  usePortfolioSummary: () => answer(answers.summary ?? summary),
  usePortfolioPerformance: () => answer(performance),
  usePortfolioCalendar: () => answer(calendar),
  useWallets: () => answer(answers.wallets),
}));

const show = (view: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <NuqsTestingAdapter>
        <TooltipProvider>{view}</TooltipProvider>
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  );
const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replaceAll('&#x27;', "'")
    .replace(/\s+/g, ' ');
const times = (text: string, part: string) => text.split(part).length - 1;

it('writes the state of the ranges and the largest part of the liquidity once each', () => {
  const text = textOf(show(<SummaryTab period="30d" />));
  expect(times(text, 'In range')).toBe(1);
  expect(times(text, `${Number(summary.allocation.chain[0]?.percent).toFixed(1)}%`)).toBe(1);
  // The colours of the days are also words.
  expect(text).toMatch(/\d+ gain \/ \d+ loss days/);
});

it('counts the positions that are not confirmed, and shows no count or total of the open ones', () => {
  const unread = { status: 'unavailable' as const, reason: "a position can't be confirmed yet" };
  const unknown = { positions: null, valueUsd: unread, percent: null };
  const open = {
    ...{ activeRanges: null, activeLiquidityUsd: unread, unclaimedFeesUsd: unread },
    unclaimed: { positions: null, largest: null },
    health: { inRange: unknown, nearEdge: unknown, outOfRange: unknown },
    allocation: { chain: [], protocol: [], token: [] },
  };
  answers.summary = { ...summary, pending: 2, ...open };
  const html = show(<SummaryTab period="30d" />);
  expect(times(textOf(html), "2 positions across your wallets can't be confirmed yet")).toBe(3);
  expect(textOf(html)).not.toMatch(/\d+ ranges?|\d+ positions? (?!across)|No liquidity|null/);
  expect(textOf(show(<SummaryTab period="30d" />))).toContain('In range');
  expect(html).toContain(unread.reason.replace("'", '&#x27;'));
  // An account with nothing else yet is not an empty one.
  answers.summary = { ...summary, ...open, pending: 1, realized: [] };
  const text = textOf(show(<SummaryTab period="30d" />));
  expect(text).toContain("1 position across your wallets can't be confirmed yet");
  expect(text).not.toContain('No liquidity');
  answers.summary = null;
});

it('keeps what the returns are measured against, and the return itself once', () => {
  const text = textOf(show(<PerformanceTab period="30d" />));
  expect(text).toContain('On deposits');
  expect(text).toMatch(/%\s+return/);
  expect(times(text, 'Won')).toBe(1);
});

it('lists the history on a phone with every figure under its name, and no table to scroll', () => {
  const html = show(<PerformanceTab period="30d" />);
  const list = html.slice(html.lastIndexOf('<ul'));
  expect(html).not.toContain('<table');
  const rows = times(list, '<li');
  expect(rows).toBeGreaterThan(1);
  for (const label of ['Net PnL', 'Capital', 'Fees'])
    expect(times(textOf(list), ` ${label} `)).toBeGreaterThanOrEqual(rows);
});

it('keeps a zero and the action of the total in the phone list', () => {
  const column = (id: string, total: ReactNode) => ({ id, label: id, cell: () => 0, total });
  const html = show(
    <SimpleTable
      aria-label="Results"
      columns={[
        column('Pool', 'Total'),
        column('Wins', 0),
        column('Fees', 1),
        { ...column('', 'Share total'), id: 'x' },
      ]}
      rows={['row']}
      rowKey={(row) => row}
      total
    />,
  );
  expect(html.match(/<dd[^>]*>0<\/dd>/g)).toHaveLength(3);
  expect(html).toContain('Share total');
});

it('names a day by its date, its result and how many positions closed', () => {
  const html = show(<CalendarTab />);
  expect(html).toMatch(/aria-label="Open Thursday, Oct 1, 2026, [+-]\$[\d.,KM]+, \d+ positions?"/);
  expect(html.match(/aria-label="Open /g)?.length).toBeGreaterThan(1);
  // Today is said, and a phone has each result in short, with its sign.
  expect(html).toMatch(/aria-label="Open [^"]+, today, /);
  expect(html).toMatch(/class="[^"]*md:hidden[^"]*">[+-]\d/);
});

it('offers a new wallet where the chain has none, so the view is never a dead end', () => {
  answers.wallets = { ...list, wallets: [] } satisfies WalletList;
  const html = show(<WalletsTab />);
  expect(textOf(html)).toContain('No wallets');
  expect(html).toContain('aria-label="New wallet"');
});

it('shows each holding with its share and the network by name', () => {
  answers.wallets = list;
  const html = show(<WalletsTab />);
  expect(html).toContain('aria-label="Holdings of ');
  expect(html).not.toContain('>Share</th>');
  expect(textOf(html)).toMatch(/\d+\.\d%/);
});
