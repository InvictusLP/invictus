'use client';

import { ArrowDown, Users } from 'lucide-react';
import { useEffect } from 'react';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { Pagination } from '@/components/ui/pagination';
import { Pill } from '@/components/ui/pill';
import { Tooltip } from '@/components/ui/tooltip';
import { useHidden } from '@/features/portfolio/components/values';
import { formatAgePair, formatCount, formatMoment, formatUsdCents } from '@/lib/format';
import { useCursorPages } from '../hooks/use-cursor-pages';
import { useReferred } from '../hooks/use-rewards';
import { Card, ColumnHead, PointsMark } from './card';

const SKELETON = ['a', 'b', 'c', 'd'];

/**
 * The people the user referred, masked, newest first, after the reference: who, when they joined, how, and the points
 * and credit they brought, each in a pill.
 */
export function Friends({ count, asOf }: { count: number; asOf: number }) {
  const { mask } = useHidden();
  const pages = useCursorPages();
  const query = useReferred(pages.cursor);
  const { page, learn } = pages;
  const next = query.data?.nextCursor ?? null;
  useEffect(() => {
    if (query.data && !query.isPlaceholderData) learn(page, next);
  }, [query.data, query.isPlaceholderData, learn, page, next]);
  const rows = query.data?.rows ?? [];
  return (
    <Card
      title="Referrals"
      className="bg-panel"
      aside={
        <div className="flex items-center gap-2">
          {pages.last > 1 ? (
            <Pagination
              aria-label="Pages of referrals"
              page={page}
              last={pages.last}
              busy={query.isFetching}
              onPage={pages.go}
            />
          ) : null}
          <Tooltip content="People referred">
            <span className="num inline-flex h-7 items-center gap-1.5 rounded-full bg-fill-3 px-3 text-white">
              <Users aria-hidden className="size-3.5" />
              {count}
            </span>
          </Tooltip>
        </div>
      }
    >
      {query.isPending ? (
        <div aria-busy="true" className="flex flex-col px-4 pb-3">
          <span role="status" className="sr-only">
            Loading
          </span>
          {SKELETON.map((key) => (
            <div key={key} aria-hidden className="flex h-14 items-center">
              <div className="h-4 w-full rounded-tag bg-fill-2" />
            </div>
          ))}
        </div>
      ) : !query.data ? (
        <ErrorState title="Referrals could not be loaded" error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState>No one has joined through your link yet</EmptyState>
      ) : (
        <div className="overflow-x-auto px-1 pb-2">
          <table aria-label="Referrals" className="w-full min-w-150 border-collapse">
            <thead>
              <tr>
                <ColumnHead>Wallet</ColumnHead>
                <ColumnHead>
                  <span className="inline-flex items-center gap-1 text-white">
                    Date joined
                    <ArrowDown aria-hidden className="size-3.5" />
                  </span>
                </ColumnHead>
                <ColumnHead>Type</ColumnHead>
                <ColumnHead>Points earned</ColumnHead>
                <ColumnHead right>Earned</ColumnHead>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="h-14 transition-colors hover:bg-fill-1">
                  <td className="num px-4 font-medium text-white">{row.handle}</td>
                  <td className="px-4">
                    <Tooltip content={formatMoment(row.joinedAt)}>
                      <span className="num text-fg-soft">{formatAgePair(asOf - row.joinedAt)}</span>
                    </Tooltip>
                  </td>
                  <td className="px-4">
                    <Pill tone="quiet" words>
                      {row.kind === 'direct' ? 'Direct' : 'Indirect'}
                    </Pill>
                  </td>
                  <td className="px-4">
                    <Pill>
                      <PointsMark className="size-3" />
                      {formatCount(row.points) ?? '—'}
                    </Pill>
                  </td>
                  <td className="px-4 text-right">
                    <Pill tone={/^0(\.0+)?$/.test(row.earnedUsd) ? 'quiet' : 'neutral'}>
                      {mask(formatUsdCents(row.earnedUsd))}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
