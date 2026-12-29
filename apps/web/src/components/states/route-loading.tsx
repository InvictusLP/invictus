'use client';

import { useSyncExternalStore } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { ContentSkeleton, type SkeletonVariant } from './content-skeleton.tsx';

const subscribeLocation = (notify: () => void) => {
  window.addEventListener('popstate', notify);
  return () => window.removeEventListener('popstate', notify);
};
const currentSearch = () => window.location.search;
const serverSearch = () => '';

/** Keep the route boundary in the same slots as the page's subsequent query skeleton. */
export function RouteLoading({ variant = 'table' }: { variant?: SkeletonVariant }) {
  const search = useSyncExternalStore(subscribeLocation, currentSearch, serverSearch);
  const params = new URLSearchParams(search);
  const selected = params.get('tab');
  const rewardsView = params.get('view');
  const content =
    variant === 'dashboard' && (selected === 'performance' || selected === 'calendar' || selected === 'wallets')
      ? selected
      : variant === 'rewards' && (rewardsView === 'leaderboard' || rewardsView === 'benefits')
        ? rewardsView
        : variant;

  if (variant === 'workstation')
    return (
      <main aria-busy="true" className="flex min-h-0 flex-1 flex-col">
        <ContentSkeleton variant="workstation" />
      </main>
    );
  const portfolio = variant === 'dashboard' || variant === 'performance';
  const positions = variant === 'positions';
  const rewards = variant === 'rewards';
  const tabs = portfolio
    ? ['Summary', 'Performance', 'Calendar', 'Wallets']
    : positions
      ? ['All', 'In range', 'Near edge', 'Out of range']
      : rewards
        ? ['Profile', 'Leaderboard', 'Benefits']
        : ['All'];
  return (
    <main aria-busy="true" className="responsive-discover flex min-h-0 flex-1 flex-col overflow-hidden">
      {variant === 'table' && <h1 className="sr-only">Discover</h1>}
      <div
        aria-hidden
        className="mobile-discovery-nav flex h-auto shrink-0 flex-col items-stretch gap-0 border-line border-b px-3 md:h-13 md:flex-row md:items-center md:justify-between md:gap-4 md:px-5"
      >
        <div className="flex h-12 shrink-0 items-center gap-6 overflow-hidden md:h-13">
          {tabs.map((tab) => (
            <span key={tab} className="shrink-0 text-fg-dim">
              {tab}
            </span>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2 border-line border-t py-2 md:border-t-0 md:py-0">
          <Skeleton className="h-9 w-20" />
          <Skeleton className="h-9 w-20" />
          <Skeleton circle className="size-9" />
        </div>
      </div>
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-hidden',
          portfolio ? 'gap-4 p-3 md:p-4 lg:p-5' : rewards ? 'mx-auto w-full max-w-6xl px-4 py-8 md:px-5' : '',
        )}
      >
        <ContentSkeleton variant={content} />
      </div>
      {variant === 'table' && <div aria-hidden className="h-12 shrink-0" />}
    </main>
  );
}
