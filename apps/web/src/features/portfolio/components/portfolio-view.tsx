'use client';

import { PORTFOLIO_PERIODS } from '@invictus/schemas';
import { Eye, EyeOff } from 'lucide-react';
import dynamic from 'next/dynamic';
import { parseAsString, parseAsStringLiteral, useQueryState } from 'nuqs';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { ShareCard } from '@/features/share/components/share-card';
import { PageBody, SubBar } from '@/features/shell/components/frame';
import { useMoney, useRememberedQuery, useRememberTab } from '@/hooks';
import { routes } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { usePortfolioCalendar, usePortfolioPerformance, usePortfolioSummary } from '../hooks/use-portfolio';
import { calendarCard, performanceCard, summaryCard } from '../model/cards';
import { CalendarTab, calendarEmpty } from './calendar-tab';
import { PeriodMenu } from './card';
import { GROUPS, PerformanceTab, performanceEmpty } from './performance-tab';
import { SummaryTab, summaryEmpty } from './summary-tab';
import { WalletChainSwitch } from './wallet-chain';

const loadWallets = () => import('./wallets-tab');
const WalletsTab = dynamic(() => loadWallets().then((m) => m.WalletsTab), {
  loading: () => <LoadingSpinner label="Loading wallets" />,
});

const TABS = ['summary', 'performance', 'calendar', 'wallets'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  summary: 'Summary',
  performance: 'Performance',
  calendar: 'Calendar',
  wallets: 'Wallets',
};
const TAB_HINT: Record<Tab, string> = {
  summary: 'What you hold',
  performance: 'What it earned',
  calendar: 'Results day by day',
  wallets: 'Funds outside positions',
};
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Portfolio: four views of one account, after the earlier terminal. The view, the period and what a view is
 * grouped by live in the URL, so a link carries them. Each view is one request, and only the view on screen is
 * asked for. The sub bar ends in hide balances on every view, so it never moves; Share, which shares what the view
 * shows, stands before it on the views of a result, and not on Wallets.
 */
// The period is kept as well as linked (`useRememberedQuery`).
const PERIOD = parseAsStringLiteral(PORTFOLIO_PERIODS);

export function PortfolioView() {
  const [tab, setTab] = useQueryState('tab', parseAsStringLiteral(TABS).withDefault('summary'));
  useRememberTab(routes.portfolio, tab);
  const [period, setPeriod] = useRememberedQuery('period', PERIOD, '30d');
  const [group] = useQueryState('group', parseAsStringLiteral(GROUPS).withDefault('position'));
  const [month] = useQueryState('month', parseAsString);
  const { density, hideBalances, set } = usePreferences();
  const money = useMoney();
  // The same queries the views make, so the card is built from the answer on screen and costs no request.
  const summary = usePortfolioSummary(period, tab === 'summary');
  const performance = usePortfolioPerformance(period, group, tab === 'performance');
  const calendar = usePortfolioCalendar(month && MONTH.test(month) ? month : null, tab === 'calendar');
  // Nothing is offered to share while the view has nothing to show: a card of an empty account says nothing.
  const card =
    tab === 'performance'
      ? performance.data && !performanceEmpty(performance.data) && performanceCard(performance.data, money)
      : tab === 'calendar'
        ? calendar.data && !calendarEmpty(calendar.data) && calendarCard(calendar.data, money)
        : tab === 'summary' && summary.data && !summaryEmpty(summary.data) && summaryCard(summary.data, money);
  return (
    // The type scale and the density of the pool list, so a row here is a row there.
    <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} asChild>
      <main data-density={density} className="responsive-discover flex min-h-0 flex-1 flex-col">
        <h1 className="sr-only">Portfolio</h1>
        {/* Below `md` the tabs and the tools are two rows, as on Discover; from `md` they share one. */}
        <SubBar className="mobile-discovery-nav h-auto flex-col items-stretch gap-0 overflow-visible px-3 md:h-13 md:flex-row md:items-center md:gap-4 md:px-5">
          <div className="h-12 shrink-0 md:h-13">
            <TabsList aria-label="Portfolio">
              {TABS.map((value) => (
                <Tooltip key={value} content={TAB_HINT[value]} side="bottom">
                  <TabsTrigger
                    value={value}
                    onFocus={value === 'wallets' ? loadWallets : undefined}
                    onPointerEnter={value === 'wallets' ? loadWallets : undefined}
                  >
                    {TAB_LABEL[value]}
                  </TabsTrigger>
                </Tooltip>
              ))}
            </TabsList>
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2 border-line border-t py-2 md:border-t-0 md:py-0">
            {/* The period belongs to the two views that are of a period; the calendar has its month, a wallet has none. */}
            {tab === 'summary' || tab === 'performance' ? <PeriodMenu value={period} onChange={setPeriod} /> : null}
            {tab === 'wallets' ? null : <ShareCard content={card || null} />}
            {/* The one chain whose wallets are managed, left of hide balances. */}
            {tab === 'wallets' ? <WalletChainSwitch /> : null}
            {/* Last, at the right edge, as on every other page. */}
            <Tooltip content={hideBalances ? 'Show balances' : 'Hide balances'}>
              <Button
                variant="icon"
                size="icon"
                aria-label="Hide balances"
                aria-pressed={hideBalances}
                onClick={() => set({ hideBalances: !hideBalances })}
              >
                {hideBalances ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </Button>
            </Tooltip>
          </div>
        </SubBar>
        <PageBody>
          {/* Every view floats its parts as cards with room around them, as Rewards does; the
            calendar and the wallets still fill the page. */}
          <div className="flex flex-1 shrink-0 flex-col gap-4 p-3 md:p-4 lg:p-5">
            <TabsContent value="summary" className="flex min-h-0 flex-1 flex-col">
              <SummaryTab period={period} />
            </TabsContent>
            <TabsContent value="performance" className="flex min-h-0 flex-1 flex-col">
              <PerformanceTab period={period} />
            </TabsContent>
            <TabsContent value="calendar" className="flex min-h-0 flex-1 flex-col">
              <CalendarTab />
            </TabsContent>
            <TabsContent value="wallets" className="flex min-h-0 flex-1 flex-col">
              <WalletsTab />
            </TabsContent>
          </div>
        </PageBody>
      </main>
    </Tabs>
  );
}
