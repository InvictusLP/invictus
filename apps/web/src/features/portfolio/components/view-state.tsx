'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ContentSkeleton, type SkeletonVariant } from '@/components/states/content-skeleton.tsx';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { SignInState } from '@/components/states/sign-in-state.tsx';
import { StaleBar } from '@/components/states/stale-notice.tsx';
import { StateScreen } from '@/components/states/state-screen';
import { VIEWS, type ViewKey } from '@/components/states/views.ts';
import { Button } from '@/components/ui/button';
import { positionUnavailable } from '@/features/positions/model/availability';
import { cn } from '@/lib/cn';
import { routes } from '@/lib/routes';
import { useAuth } from '@/providers/auth';

type ViewStateProps<T> = {
  query: UseQueryResult<T, unknown>;
  view: ViewKey;
  /** True for an answer that has nothing to show: the account has no history. */
  isEmpty?: (data: T) => boolean;
  empty?: string;
  /** The next step from an empty view. */
  action?: ReactNode;
  children: (data: T) => ReactNode;
  /** The view takes the height of the page, for one that lays out panes of its own. */
  fill?: boolean;
  skeleton?: SkeletonVariant;
};

/**
 * One view of an account in the state it is in. Loading ends, a failure says what failed, an account with no history
 * says so, and figures that could not be read again stay on screen, marked as old with their time.
 */
export function ViewState<T>({
  query,
  view,
  isEmpty,
  empty,
  action,
  children,
  fill = false,
  skeleton,
}: ViewStateProps<T>) {
  const auth = useAuth();
  const { Icon, name, skeleton: shape } = VIEWS[view];
  const retry = () => void query.refetch();
  if (auth.status === 'signed-out') return <SignInState context={view} />;
  if (auth.status === 'loading' || query.isPending)
    return <ContentSkeleton variant={skeleton ?? shape} label={`Loading ${name.toLowerCase()}`} />;
  if ((view === 'positions' || view === 'portfolio') && positionUnavailable(query.error))
    return (
      <StateScreen
        alert
        code="503"
        title={`${name} unavailable`}
        actions={
          <Button variant="quiet" size="lg" onClick={retry}>
            Try again
          </Button>
        }
      >
        Position data couldn’t be verified.
      </StateScreen>
    );
  if (!query.data) return <ErrorState title={`${name} could not be loaded`} error={query.error} onRetry={retry} />;
  const stale = query.isError ? <StaleBar error={query.error} at={query.dataUpdatedAt} onRetry={retry} /> : null;
  if (isEmpty?.(query.data))
    return (
      <>
        {stale}
        <EmptyState icon={Icon} action={action}>
          {empty}
        </EmptyState>
      </>
    );
  return (
    <div className={cn('content-enter flex w-full flex-col gap-4', fill && 'min-h-0 flex-1')}>
      {stale}
      {children(query.data)}
    </div>
  );
}

/** The next step from an account with nothing to show yet, as on Positions: a pool to open a position in. */
export function FindPool() {
  return (
    <Button asChild variant="chip">
      <Link prefetch={false} href={routes.discover}>
        Find a pool
      </Link>
    </Button>
  );
}
