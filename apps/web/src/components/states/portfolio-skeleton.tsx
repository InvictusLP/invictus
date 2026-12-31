'use client';

import { parseAsString, useQueryState } from 'nuqs';
import { Group, Panel } from 'react-resizable-panels';
import { PANEL } from '@/components/ui/panel';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { Skeleton } from '@/components/ui/skeleton';
import { placesOf } from '@/features/portfolio/components/calendar-grid.ts';
import {
  Card,
  CardHead,
  Figure,
  Figures,
  Region,
  WALLET_COLUMNS,
  WALLET_ROWS,
} from '@/features/portfolio/components/card';
import { SimpleTable } from '@/features/portfolio/components/simple-table';
import { useMediaQuery } from '@/hooks';
import { cn } from '@/lib/cn';

const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const ROWS = ['one', 'two', 'three', 'four'];

function FigureValuePlaceholder() {
  return (
    <span aria-hidden className="relative block">
      <span className="invisible">—</span>
      <Skeleton className="absolute inset-y-1 left-0 w-28 max-w-full" />
    </span>
  );
}

function FigurePlaceholder({ label }: { label: string }) {
  return (
    <Figure
      label={label}
      {...(label === 'Portfolio value' ? { className: 'col-span-2 xl:col-span-1' } : {})}
      under={<Skeleton className="h-3 w-20" />}
      aside={
        label === 'Unclaimed' ? (
          <span className="hidden md:inline-flex">
            <Skeleton className="h-8 w-16" />
          </span>
        ) : null
      }
    >
      <FigureValuePlaceholder />
    </Figure>
  );
}

function RegionPlaceholder({ title, rows = 4 }: { title: string; rows?: number }) {
  return (
    <Region
      title={title}
      {...(title === 'Win rate' ? { lead: <FigureValuePlaceholder /> } : {})}
      control={title === 'Allocation' ? <Skeleton className="h-8 w-48" /> : null}
    >
      <ul className="flex flex-col gap-4">
        {ROWS.slice(0, rows).map((row) => (
          <li key={row} className="flex flex-col gap-2">
            <div className="flex h-5 items-center gap-2.5">
              <Skeleton circle className="size-4" />
              <Skeleton className="h-3 w-24" />
              <Skeleton className="ml-auto h-3 w-20" />
            </div>
            {/* The positions opened are a count, with no bar of their own. */}
            {title === 'Win rate' && row === 'three' ? null : <Skeleton className="h-0.75 w-full" />}
          </li>
        ))}
      </ul>
    </Region>
  );
}

/**
 * The weeks of the heatmap as it draws them for a full history of 182 days that ends today: 27 calendar weeks, or 26 when
 * today is a Sunday (UTC). A phone shows the newest 13.
 */
function HeatmapPlaceholder() {
  const wide = useMediaQuery('(width >= 768px)');
  const weeks = wide ? (new Date().getUTCDay() === 0 ? 26 : 27) : 13;
  const width = weeks * 18;
  return (
    <svg aria-hidden viewBox={`0 0 ${width + 18} 138`} className="h-auto w-full">
      <defs>
        <pattern id="heat-week" x="22" y="0" width="18" height="138" patternUnits="userSpaceOnUse">
          {WEEK.map((day, index) => (
            <rect key={day} y={16 + index * 18} width="14" height="14" rx="3" className="fill-fill-2" />
          ))}
        </pattern>
      </defs>
      <rect x="22" width={width} height="138" fill="url(#heat-week)" />
    </svg>
  );
}

export function PortfolioSkeleton({ performance = false }: { performance?: boolean }) {
  const labels = performance
    ? ['Realized PnL', 'Fees', 'Volume', 'Expected value', 'Best day', 'Worst day']
    : ['Portfolio value', 'Total PnL', 'Liquidity', 'Wallets', 'Unclaimed'];
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <Figures
        columns={
          performance ? 'grid-cols-2 md:grid-cols-3 xl:grid-cols-6' : 'grid-cols-2 md:grid-cols-3 xl:grid-cols-5'
        }
      >
        {labels.map((label) => (
          <FigurePlaceholder key={label} label={label} />
        ))}
      </Figures>
      {performance ? null : <Skeleton className="h-12 w-full md:hidden" />}
      {performance ? (
        <Card>
          <CardHead title="Realized PnL">
            <Skeleton className="h-8 w-40" />
          </CardHead>
          <div className="px-5 pt-1 pb-5">
            <div className="mb-2 flex h-5 gap-4">
              <Skeleton className="h-3 w-14" />
              <Skeleton className="h-3 w-14" />
            </div>
            <div className="relative h-80">
              <PortfolioPlotPlaceholder />
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="px-5 py-5 lg:col-span-2">
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex h-5 justify-between">
                <span className="font-medium text-meta text-white">Daily PnL</span>
                <Skeleton className="h-3 w-20" />
              </div>
              <HeatmapPlaceholder />
            </div>
          </Card>
          <RegionPlaceholder title="Range health" rows={3} />
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <RegionPlaceholder title={performance ? 'Win rate' : 'Allocation'} rows={performance ? 3 : 4} />
        {performance ? (
          <Region title="Returns">
            <div className="flex flex-1 flex-col justify-end gap-2">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-3.5 w-full" />
            </div>
          </Region>
        ) : (
          <RegionPlaceholder title="PnL by pool" />
        )}
      </div>
      {performance ? <HistoryPlaceholder /> : null}
    </div>
  );
}

export function PortfolioCalendarSkeleton() {
  const [month] = useQueryState('month', parseAsString);
  const shown = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : new Date().toISOString().slice(0, 7);
  return (
    <Card className="min-h-0 flex-1">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-2">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-9 w-36" />
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
        <div className="flex min-h-0 flex-1 md:min-w-200 flex-col">
          <div className="grid h-10 shrink-0 grid-cols-7 items-center gap-1 px-2 max-md:text-center md:gap-1.5 md:px-5">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
              <span key={day} className="text-fg-dim text-meta">
                {day}
              </span>
            ))}
          </div>
          <div className="grid flex-1 auto-rows-fr grid-cols-7 gap-1 px-2 pb-2 md:gap-1.5 md:px-5 md:pb-5">
            {placesOf(shown).map(({ key, day }) =>
              day === null ? (
                <div key={key} />
              ) : (
                <div
                  key={key}
                  className="flex min-h-14 min-w-0 flex-col items-center justify-between rounded-control px-0.5 py-1.5 inset-ring inset-ring-line-soft md:min-h-24 md:items-start md:p-3"
                >
                  <Skeleton className="h-3 w-5" />
                  <Skeleton className="h-3 w-8 md:h-5 md:w-16" />
                  <Skeleton className="hidden h-3 w-12 md:block" />
                </div>
              ),
            )}
          </div>
        </div>
      </div>
      <footer className="flex min-h-12 shrink-0 items-center justify-between border-line border-t px-5 py-2">
        <span className="text-fg-dim text-meta">UTC</span>
        <Skeleton className="h-4 w-40" />
      </footer>
    </Card>
  );
}

export function PortfolioWalletsSkeleton() {
  const phone = !useMediaQuery('(width >= 700px)');
  const wide = useMediaQuery('(width >= 1024px)');
  const list = (
    <>
      <CardHead title="Wallets">
        <div className="flex items-center gap-3">
          <Skeleton className="h-4 w-16" />
          <Skeleton className={phone ? 'size-9' : 'h-9 w-20'} />
          <Skeleton className={phone ? 'size-9' : 'h-9 w-20'} />
        </div>
      </CardHead>
      {ROWS.slice(0, 1).map((row) => (
        <div key={row} className="flex h-18 shrink-0 items-center gap-1 border-line-soft border-t pr-3 pl-5">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-3 w-32" />
          </div>
          <div className="ml-auto flex gap-2">
            <Skeleton className="h-6 w-20" />
            {['copy', 'rename', 'remove'].map((action) => (
              <Skeleton key={action} className="size-9" />
            ))}
          </div>
        </div>
      ))}
    </>
  );
  const actions = (
    <>
      <CardHead title="Quick actions">
        <Skeleton className="h-3 w-24" />
      </CardHead>
      <div className="relative min-h-0 flex-1 overflow-hidden border-line-soft border-t">
        <div className="-mr-px -mb-px grid h-full grid-cols-3 grid-rows-2">
          {['Send', 'Receive', 'Transfer', 'Distribute', 'Bridge', 'Consolidate'].map((label) => (
            <div
              key={label}
              className="flex min-h-28 flex-col items-center justify-center gap-2.5 border-line-soft border-r border-b"
            >
              <Skeleton circle className="size-11" />
              <span className="font-medium text-fg-soft text-meta">{label}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
  const holdings = (
    <>
      <CardHead title="Holdings">
        <Skeleton className="h-8 w-24" />
      </CardHead>
      <div className="px-5 pb-3">
        <Skeleton className="h-1 w-full" />
      </div>
      <SimpleTable
        aria-label="Loading holdings"
        columns={['Asset', 'Balance', 'Value'].map((label, index) => ({
          id: label,
          label,
          cell: () =>
            index === 0 ? (
              <div className="flex items-center gap-3">
                <Skeleton circle className="size-8" />
                <div className="flex flex-col gap-1">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-20 md:w-28" />
                </div>
              </div>
            ) : (
              <span className="flex justify-end">
                <Skeleton className="h-4 w-12 md:w-20" />
              </span>
            ),
        }))}
        rows={ROWS}
        rowKey={(row) => row}
      />
    </>
  );
  if (!wide)
    return (
      <div aria-hidden className="flex flex-col gap-4">
        <Card>{list}</Card>
        <Card className="min-h-72">{actions}</Card>
        <Card>{holdings}</Card>
      </div>
    );
  return (
    <div aria-hidden className="flex min-h-150 flex-1 flex-col">
      <Group orientation="vertical" defaultLayout={WALLET_ROWS}>
        <Panel id="top" minSize="28">
          <Group orientation="horizontal" defaultLayout={WALLET_COLUMNS}>
            <Panel id="list" minSize="40" className="flex min-w-0 flex-col">
              <section className={cn(PANEL, 'flex min-h-0 flex-1 flex-col overflow-hidden')}>{list}</section>
            </Panel>
            <ResizeHandle />
            <Panel id="actions" minSize="26" className="flex min-w-0 flex-col">
              <section className={cn(PANEL, 'flex min-h-0 flex-1 flex-col overflow-hidden')}>{actions}</section>
            </Panel>
          </Group>
        </Panel>
        <ResizeHandle across />
        <Panel id="holdings" minSize="24" className="flex min-h-0 flex-col">
          <section className={cn(PANEL, 'flex min-h-0 flex-1 flex-col overflow-hidden')}>{holdings}</section>
        </Panel>
      </Group>
    </div>
  );
}

function PortfolioPlotPlaceholder() {
  const [period] = useQueryState('period', parseAsString);
  const count = period === '7d' ? 7 : period === '14d' ? 14 : 30;
  const bars = Array.from({ length: count }, (_, index) => ({
    key: `slot-${index}`,
    x: ((index + 0.5) / count) * 100,
  }));
  return (
    <div aria-hidden className="absolute inset-0 flex flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col justify-between py-1.5">
          {['top', 'upper', 'middle', 'lower', 'bottom'].map((line) => (
            <div key={line} className="border-line-soft border-t" />
          ))}
          <svg aria-hidden className="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none">
            {bars.map(({ key, x }) => (
              <rect key={key} x={x - 0.8} y="35" width="1.6" height="60" rx="0.5" className="fill-fill-2" />
            ))}
          </svg>
        </div>
        <div className="flex w-13 shrink-0 flex-col justify-between py-1.5 pl-2.5">
          {['a', 'b', 'c', 'd', 'e'].map((key) => (
            <Skeleton key={key} className="h-2.5 w-8" />
          ))}
        </div>
      </div>
      <div className="flex h-5.5 shrink-0 items-end justify-between pr-13">
        {['a', 'b', 'c', 'd', 'e'].map((key) => (
          <Skeleton key={key} className="h-2.5 w-7" />
        ))}
      </div>
    </div>
  );
}

function HistoryPlaceholder() {
  const [group] = useQueryState('group', parseAsString);
  const subject = group === 'token' ? 'Token' : group === 'pool' ? 'Pool' : 'Position';
  const headings = [subject, 'Capital', 'Fees', subject === 'Position' ? 'Held' : 'Win rate', 'Net PnL', ''];
  return (
    <Card>
      <CardHead title="History">
        <Skeleton className="h-8 w-52 md:w-64" />
      </CardHead>
      <SimpleTable
        aria-label="Loading history"
        columns={headings.map((label, index) => ({
          id: label || 'share',
          label,
          lead: label === 'Net PnL',
          total:
            index === 0 ? (
              'Total'
            ) : label === '' ? null : (
              <span className="flex justify-end">
                <Skeleton className="h-4 w-16" />
              </span>
            ),
          cell: () =>
            index === 0 ? (
              <div className="flex items-center gap-3">
                <Skeleton circle className="size-8" />
                <div className="flex flex-col gap-1">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3 w-24" />
                </div>
              </div>
            ) : (
              <span className="flex justify-end">
                <Skeleton className={label === '' ? 'size-9' : 'h-4 w-20'} />
              </span>
            ),
        }))}
        rows={ROWS}
        rowKey={(row) => row}
        total
      />
    </Card>
  );
}
