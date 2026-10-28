'use client';

import { useState } from 'react';
import { errorCase } from '@/api';
import { ContentSkeleton } from '@/components/states/content-skeleton.tsx';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { SignInState } from '@/components/states/sign-in-state.tsx';
import { HeroDots } from '@/components/ui/hero-dots';
import { Pill } from '@/components/ui/pill';
import { Switch } from '@/components/ui/switch';
import { Tooltip } from '@/components/ui/tooltip';
import type { LeaderboardPage } from '@/internal/schemas/private';
import { cn } from '@/lib/cn';
import { formatCount, formatMoment } from '@/lib/format';
import { useAuth } from '@/providers/auth';
import { useLeaderboard, useRewards } from '../hooks/use-rewards';
import { Avatar } from './avatar';
import { Card, ColumnHead, OWN_ROW, PointsMark, YouTag } from './card';

const rankText = (rank: number) => formatCount(String(rank)) ?? String(rank);
/**
 * The podium (owner, 2026-10-23: premium and gamified): gold, silver and bronze, each a metal from its light top to its
 * dark foot with a darker edge, and the row it marks: an edge of the metal at the left and a wash of it fading out.
 */
const METAL = [
  {
    name: 'Gold',
    key: 'gold',
    row: 'bg-[linear-gradient(90deg,color-mix(in_oklab,var(--color-gold)_13%,transparent),transparent_55%)] shadow-[inset_2px_0_0_var(--color-gold)]',
  },
  {
    name: 'Silver',
    key: 'silver',
    row: 'bg-[linear-gradient(90deg,color-mix(in_oklab,var(--color-silver)_11%,transparent),transparent_55%)] shadow-[inset_2px_0_0_var(--color-silver)]',
  },
  {
    name: 'Bronze',
    key: 'bronze',
    row: 'bg-[linear-gradient(90deg,color-mix(in_oklab,var(--color-bronze)_13%,transparent),transparent_55%)] shadow-[inset_2px_0_0_var(--color-bronze)]',
  },
] as const;

/** A medal of the podium: a disc of its metal under a crown of the same, with the rank in dark ink on it. */
function Medal({ rank }: { rank: 1 | 2 | 3 }) {
  const metal = METAL[rank - 1] ?? METAL[0];
  const id = `medal-${rank}`;
  return (
    <svg role="img" aria-label={`${metal.name}, rank ${rank}`} viewBox="0 0 32 38" className="block h-11 w-9.5">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={`var(--color-${metal.key}-top)`} />
          <stop offset="0.5" stopColor={`var(--color-${metal.key})`} />
          <stop offset="1" stopColor={`var(--color-${metal.key}-foot)`} />
        </linearGradient>
      </defs>
      {/* The crown: three points with a jewel on each, standing on the disc. */}
      <path
        d="M8.5 13 L6.5 4.5 L11.8 8.6 L16 2.5 L20.2 8.6 L25.5 4.5 L23.5 13 Z"
        fill={`url(#${id})`}
        stroke={`var(--color-${metal.key}-edge)`}
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
      <circle
        cx="6.5"
        cy="4.3"
        r="1.4"
        fill={`url(#${id})`}
        stroke={`var(--color-${metal.key}-edge)`}
        strokeWidth="0.7"
      />
      <circle
        cx="16"
        cy="2.2"
        r="1.5"
        fill={`url(#${id})`}
        stroke={`var(--color-${metal.key}-edge)`}
        strokeWidth="0.7"
      />
      <circle
        cx="25.5"
        cy="4.3"
        r="1.4"
        fill={`url(#${id})`}
        stroke={`var(--color-${metal.key}-edge)`}
        strokeWidth="0.7"
      />
      <circle
        cx="16"
        cy="24.5"
        r="12.5"
        fill={`url(#${id})`}
        stroke={`var(--color-${metal.key}-edge)`}
        strokeWidth="1"
      />
      {/* A thin light ring inside the edge, as struck metal catches it. */}
      <circle cx="16" cy="24.5" r="10.4" fill="none" stroke="var(--color-medal-shine)" strokeWidth="0.8" />
      <text
        x="16"
        y="24.5"
        textAnchor="middle"
        dominantBaseline="central"
        fill="var(--color-medal-ink)"
        className="font-bold font-sans"
        fontSize="13"
      >
        {rank}
      </text>
    </svg>
  );
}

/**
 * The user centred, after the reference: avatar, handle, points in a large pill, and under it the stored rank and the
 * switch that shows or hides them. The summary is read from the cache only, never asked for here: this view asks for
 * the ranking alone; opened directly, it shows the pseudonymous id and the frame of the first tier.
 */
function Me({ board, listed, onListed }: { board: LeaderboardPage; listed: boolean; onListed: (on: boolean) => void }) {
  const summary = useRewards(false).data;
  const { me } = board;
  const changed = listed !== me.listed;
  return (
    <section
      aria-label="Your rank"
      className="relative isolate -mx-4 flex flex-col items-center gap-3 px-4 py-4 text-center"
    >
      <HeroDots />
      <Avatar level={summary?.me.tier ?? 1} levels={summary?.tiers.length ?? 6} />
      <h2 className="font-semibold text-num text-white">{summary?.referral.code ?? me.id}</h2>
      <Pill size="lg">
        <PointsMark className="size-4.5" />
        {formatCount(me.total) ?? '—'}
      </Pill>
      <div className="flex items-center gap-2">
        <span className="num inline-flex h-8 items-center gap-2.5 rounded-full bg-fill-2 px-3.5 text-meta">
          <span className="font-sans text-fg-soft">Rank</span>
          <span className="font-medium text-white">
            {me.rank === null ? (me.listed ? 'No points yet' : 'Not on the leaderboard') : rankText(me.rank)}
          </span>
        </span>
        <Tooltip
          content={
            changed
              ? 'Takes effect at the next snapshot'
              : listed
                ? 'Others see your id and points'
                : 'Hidden from others'
          }
        >
          <span className="inline-flex h-8 items-center gap-2 rounded-full bg-fill-2 px-3">
            <Switch aria-label="Show me on the leaderboard" checked={listed} onCheckedChange={onListed} />
          </span>
        </Tooltip>
      </div>
    </section>
  );
}

/**
 * Leaderboard, after the reference screen (owner, 2026-10-15): the user centred with their own stored rank, then one
 * card with the top 100 of a stored snapshot under pseudonymous ids, total points in a pill. Nothing counts the rows:
 * the top 100 is the first page of the snapshot, one request.
 */
export function LeaderboardTab() {
  // The first page of the snapshot is the top 100 (owner, 2026-10-15): the view shows it alone, with no page steps.
  const query = useLeaderboard(null);
  const board = query.data;
  // The prototype has no API to write to: the switch is kept on this page. Null while it was not touched.
  const [listed, setListed] = useState<boolean | null>(null);

  const auth = useAuth();
  if (auth.status === 'signed-out') return <SignInState context="rewards" />;
  if (query.isPending) return <ContentSkeleton variant="leaderboard" label="Loading the leaderboard" />;
  if (!board)
    return (
      <ErrorState
        title="The leaderboard could not be loaded"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );

  return (
    <div className="content-enter flex flex-col gap-9">
      <Me board={board} listed={listed ?? board.me.listed} onListed={setListed} />
      <Card
        title="Top 100"
        className="bg-panel"
        aside={<span className="text-fg-dim text-meta">As of {formatMoment(board.asOf)}</span>}
      >
        {board.rows.length === 0 ? (
          <EmptyState>No one is ranked yet. The first snapshot is taken once someone earns points</EmptyState>
        ) : (
          <>
            {query.isError ? (
              <p role="alert" className="px-5 pb-2 text-meta text-neg">
                Not updating: {errorCase(query.error).code} {errorCase(query.error).reason}
              </p>
            ) : null}
            <div className="overflow-x-auto px-1 pb-2">
              <table aria-label="Leaderboard" className="w-full min-w-150 border-collapse">
                <thead>
                  <tr>
                    <ColumnHead>Rank</ColumnHead>
                    <ColumnHead>User ID</ColumnHead>
                    <ColumnHead>Total points</ColumnHead>
                    <ColumnHead>Trading</ColumnHead>
                    <ColumnHead>Referrals</ColumnHead>
                  </tr>
                </thead>
                <tbody>
                  {board.rows.map((row) => {
                    const own = row.id === board.me.id;
                    const top = row.rank <= 3;
                    const podium = top ? METAL[row.rank - 1] : null;
                    return (
                      <tr
                        key={row.rank}
                        aria-current={own ? 'true' : undefined}
                        className={cn(
                          'h-14 transition-colors hover:bg-fill-1',
                          // The first three end in a line, as the reference sets them apart.
                          row.rank === 3 && 'border-line border-b',
                          // The user's own mark wins over the podium's, so they always find themselves.
                          own ? OWN_ROW : podium?.row,
                        )}
                      >
                        <td className="num w-24 px-4">
                          {top ? (
                            <Medal rank={row.rank as 1 | 2 | 3} />
                          ) : (
                            <span className="pl-2.5 text-fg-dim">{rankText(row.rank)}</span>
                          )}
                        </td>
                        <td className={cn('num px-4', top || own ? 'font-medium text-white' : 'text-fg')}>
                          {row.id}
                          {own ? (
                            <span className="ml-2 align-middle">
                              <YouTag />
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4">
                          <Pill>
                            <PointsMark className="size-3" />
                            {formatCount(row.total) ?? '—'}
                          </Pill>
                        </td>
                        <td className="px-4">
                          <span className="num inline-flex items-center gap-1.5 text-fg-dim">
                            <PointsMark className="size-3 text-fg-faint" />
                            {formatCount(row.trading) ?? '—'}
                          </span>
                        </td>
                        <td className="px-4">
                          <span className="num inline-flex items-center gap-1.5 text-fg-dim">
                            <PointsMark className="size-3 text-fg-faint" />
                            {formatCount(row.referral) ?? '—'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
