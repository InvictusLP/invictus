'use client';

import { lazy, Suspense } from 'react';
import { LoadingSpinner } from '@/components/ui/loading-spinner.tsx';
import { Skeleton } from '@/components/ui/skeleton';

import { ShellSkeleton } from './shell-skeleton.tsx';

// Route-specific skeletons must not pull the chart, table and resizer dependencies into every screen.
const PositionsSkeleton = lazy(() =>
  import('./positions-skeleton.tsx').then((module) => ({ default: module.PositionsSkeleton })),
);
const DiscoverSkeleton = lazy(() =>
  import('./discover-skeleton.tsx').then((module) => ({ default: module.DiscoverSkeleton })),
);
const PortfolioSkeleton = lazy(() =>
  import('./portfolio-skeleton.tsx').then((module) => ({ default: module.PortfolioSkeleton })),
);
const PortfolioCalendarSkeleton = lazy(() =>
  import('./portfolio-skeleton.tsx').then((module) => ({ default: module.PortfolioCalendarSkeleton })),
);
const PortfolioWalletsSkeleton = lazy(() =>
  import('./portfolio-skeleton.tsx').then((module) => ({ default: module.PortfolioWalletsSkeleton })),
);
const RewardsSkeleton = lazy(() =>
  import('./rewards-skeleton.tsx').then((module) => ({ default: module.RewardsSkeleton })),
);
const WorkstationSkeleton = lazy(() =>
  import('./workstation-skeleton.tsx').then((module) => ({ default: module.WorkstationSkeleton })),
);

export type SkeletonVariant =
  | 'table'
  | 'rows'
  | 'dashboard'
  | 'performance'
  | 'chart'
  | 'form'
  | 'account'
  | 'settings'
  | 'positions'
  | 'rewards'
  | 'leaderboard'
  | 'benefits'
  | 'workstation'
  | 'wallets'
  | 'calendar';
const CARDS = ['a', 'b', 'c', 'd'];

const TOOLS = ['cursor', 'line', 'lines', 'wave', 'box', 'brush', 'text', 'flag', 'ruler', 'eraser'];
const AXIS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

/**
 * The chart as the library draws it (one to one): the top bar of timeframe, style, indicators and
 * unit at the left and its buttons at the right; the drawing tools down the left (not on a phone); the status line over the pane;
 * the price axis at the right and the time axis under it.
 */
function ChartSkeleton() {
  return (
    <div aria-hidden data-chart-skeleton className="flex min-h-40 flex-1 flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center gap-4 border-line border-b px-4">
        <Skeleton className="h-4 w-9" />
        <Skeleton className="size-4" />
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-14" />
        <span className="ml-auto flex items-center gap-4">
          {CARDS.map((id) => (
            <Skeleton key={id} className="size-4" />
          ))}
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="hidden w-11 shrink-0 flex-col items-center gap-4.5 overflow-hidden py-3 lg:flex">
          {TOOLS.map((tool) => (
            <Skeleton key={tool} className="size-4" />
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col gap-2 px-2.5 py-2.5">
              <Skeleton className="h-3.5 w-72 max-w-full" />
              <Skeleton className="h-3 w-24" />
            </div>
            <div className="flex w-16 shrink-0 flex-col justify-between px-2 py-3">
              {AXIS.map((id) => (
                <Skeleton key={id} className="h-2.5 w-full" />
              ))}
            </div>
          </div>
          <div className="flex h-5.5 shrink-0 items-center justify-between pr-20 pl-6">
            {CARDS.map((id) => (
              <Skeleton key={id} className="h-2.5 w-10" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function FormSkeleton() {
  return (
    <div className="flex flex-col gap-5 p-4">
      <div className="flex justify-between">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-6 w-20" />
      </div>
      <Skeleton className="h-36 w-full" />
      {CARDS.slice(0, 2).map((id) => (
        <div key={id} className="flex flex-col gap-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-14 w-full" />
        </div>
      ))}
      <Skeleton className="h-11 w-full" />
    </div>
  );
}

/** Rows with a mark, a line of text and a control, as the alert rules. */
function RowsSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      {CARDS.map((id) => (
        <Skeleton key={id} className="h-14 w-full rounded-control" />
      ))}
    </div>
  );
}

/** Content-shaped placeholders share the exact layout slots of their loaded views. One accessible status per group. */
export function ContentSkeleton({
  variant = 'table',
  label = 'Loading content',
}: {
  variant?: SkeletonVariant;
  label?: string;
}) {
  return (
    <div aria-busy="true" className="relative flex min-h-0 w-full flex-1 flex-col">
      <LoadingSpinner label={label} className="absolute top-3 right-3 z-40" />
      <Suspense fallback={null}>
        {variant === 'chart' ? (
          <ChartSkeleton />
        ) : variant === 'account' || variant === 'settings' ? (
          <ShellSkeleton account={variant === 'account'} />
        ) : variant === 'positions' ? (
          <PositionsSkeleton />
        ) : variant === 'rows' ? (
          <RowsSkeleton />
        ) : variant === 'form' ? (
          <FormSkeleton />
        ) : variant === 'workstation' ? (
          <WorkstationSkeleton chart={<ChartSkeleton />} />
        ) : variant === 'calendar' ? (
          <PortfolioCalendarSkeleton />
        ) : variant === 'rewards' || variant === 'leaderboard' || variant === 'benefits' ? (
          <RewardsSkeleton view={variant === 'rewards' ? 'profile' : variant} />
        ) : variant === 'wallets' ? (
          <PortfolioWalletsSkeleton />
        ) : variant === 'dashboard' || variant === 'performance' ? (
          <PortfolioSkeleton performance={variant === 'performance'} />
        ) : (
          <DiscoverSkeleton />
        )}
      </Suspense>
    </div>
  );
}
