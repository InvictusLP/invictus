'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { errorCase } from '@/api';
import { ContentSkeleton, type SkeletonVariant } from '@/components/states/content-skeleton.tsx';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { SignInState } from '@/components/states/sign-in-state.tsx';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { routes } from '@/lib/routes';
import { useAuth } from '@/providers/auth';

type ViewStateProps<T> = {
  query: UseQueryResult<T, unknown>;
  /** What the view is, in the words of its failure: "The portfolio could not be loaded". */
  name: string;
  /** True for an answer that has nothing to show: the account has no history. */
  isEmpty: (data: T) => boolean;
  empty: ReactNode;
  children: (data: T) => ReactNode;
  /** The view takes the height of the page, for one that lays out panes of its own. */
  fill?: boolean;
  skeleton?: SkeletonVariant;
};

/**
 * One view of the portfolio in the state it is in. Loading ends, a failure says what failed, an account with no
 * history says so, and figures that could not be read again stay on screen with a line that says they are not
 * updating.
 */
export function ViewState<T>({ query, name, isEmpty, empty, children, fill = false, skeleton }: ViewStateProps<T>) {
  const auth = useAuth();
  if (auth.status === 'signed-out') return <SignInState context={name} />;
  if (auth.status === 'loading' || query.isPending)
    return (
      <ContentSkeleton
        variant={
          skeleton ??
          (name.toLowerCase().includes('position')
            ? 'positions'
            : name.toLowerCase().includes('reward')
              ? 'rewards'
              : name.toLowerCase().includes('wallet')
                ? 'wallets'
                : name.toLowerCase().includes('calendar')
                  ? 'calendar'
                  : 'dashboard')
        }
        label={`Loading ${name.replace(/^The /, '').toLowerCase()}`}
      />
    );
  if (!query.data)
    return (
      <ErrorState title={`${name} could not be loaded`} error={query.error} onRetry={() => void query.refetch()} />
    );
  if (isEmpty(query.data)) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className={cn('content-enter flex w-full flex-col gap-4', fill && 'min-h-0 flex-1')}>
      {query.isError ? (
        <p role="alert" className="rounded-panel bg-neg/8 px-4 py-2.5 text-meta text-neg inset-ring inset-ring-neg/30">
          Not updating: {errorCase(query.error).code} {errorCase(query.error).reason}
        </p>
      ) : null}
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
