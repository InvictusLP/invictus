'use client';

import { ChevronsUp, Crown, Users } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { HeroDots } from '@/components/ui/hero-dots';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { useHidden } from '@/features/portfolio';
import type { Rewards } from '@/internal/schemas/private';
import { formatCount, formatDay, formatUsdCents, formatUsdExact } from '@/lib/format';
import { multiplierText, percentText, roman, tierOf } from '../model/labels';
import { ladderFill, referralShare, volumeToGo } from '../model/tiers';
import { Avatar } from './avatar';
import { PointsMark } from './card';

const dayOf = (seconds: number) => formatDay(new Date(seconds * 1000).toISOString().slice(0, 10)) ?? '—';

/**
 * The top of Profile, after the reference screen (owner, 2026-10-15): the user centred with their rewards rate, their
 * referral rate and tier; then their points and earnings at the left and the referral actions at the right; then what
 * the next level brings and how far it is, over one line of progress across the page.
 */
export function Standing({ data, code, actions }: { data: Rewards; code: string; actions: ReactNode }) {
  const { mask } = useHidden();
  const { current, next } = tierOf(data.tiers, data.me.tier);
  const share = referralShare(data.referral, data.referralTiers, data.asOf);
  const index = data.tiers.findIndex((tier) => tier.level === data.me.tier);
  const fill = next ? (index < 0 ? 0 : (ladderFill(data.tiers, data.me.tier, data.me.volumeUsd)[index] ?? 0)) : 100;
  const left = volumeToGo(data.tiers, data.me.tier, data.me.volumeUsd);
  const gradient = useId();
  return (
    <section aria-label="Your profile" className="flex flex-col gap-5">
      {/* The ring of dots of the landing site's hero fills the room on either side of the user (owner, 2026-10-15). */}
      <div className="relative isolate -mx-4 flex flex-col items-center gap-1 px-4 py-4 text-center">
        <HeroDots />
        <Avatar level={data.me.tier} levels={data.tiers.length} />
        <h2 className="mt-2 font-semibold text-num text-white">{code}</h2>
        <span className="font-medium text-title text-white tracking-tight">
          {current ? multiplierText(current.pointsMultiplier) : '—'} Rewards
        </span>
        <span className="flex items-center gap-2 font-medium text-num text-white">
          <Tooltip
            content={
              share.beta && data.referral.beta
                ? `Beta seat until ${dayOf(data.referral.beta.endsAt)}, then level ${roman(data.referral.tier)}`
                : `Referral level ${roman(data.referral.tier)} of ${roman(data.referralTiers.length)}`
            }
          >
            <span className="flex cursor-default items-center gap-2">
              {percentText(share.sharePercent)} Referral rate
              {share.beta ? <Tag tone="own">Beta</Tag> : null}
            </span>
          </Tooltip>
          <Tooltip content="People referred">
            <span className="num inline-flex items-center gap-1 text-fg-soft">
              <Users aria-hidden className="size-3.5" />
              {data.referral.userCount}
            </span>
          </Tooltip>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-fg-soft text-meta">
          <Crown aria-hidden className="size-3.5" />
          {current?.name ?? 'Unknown tier'}
        </span>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Tooltip content="Points have no money value and are not a token">
            <span className="flex cursor-default items-center gap-2">
              <PointsMark className="size-5" />
              <span className="num font-medium text-title text-white">{formatCount(data.points.total) ?? '—'}</span>
              <span className="text-fg-soft text-meta">Points</span>
            </span>
          </Tooltip>
          <span className="flex items-center gap-2">
            <span className="num font-medium text-title text-white">{mask(formatUsdCents(data.earnedUsd))}</span>
            <span className="text-fg-soft text-meta">Earned</span>
          </span>
        </div>
        <div className="flex items-center gap-2">{actions}</div>
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-meta">
          <span className="flex items-center gap-1.5 text-fg">
            <ChevronsUp aria-hidden className="size-3.5 text-accent-hi" />
            {next ? (
              <>
                Next level:{' '}
                <span className="font-medium text-white">{multiplierText(next.pointsMultiplier)} rewards</span> rate for
                points
              </>
            ) : (
              'Top level reached'
            )}
          </span>
          {next && left !== null ? (
            <span className="text-fg-soft">
              Trade <span className="num text-white">{mask(formatUsdExact(left))}</span> more to reach{' '}
              <span className="font-medium text-white">{next.name}</span>
            </span>
          ) : null}
        </div>
        {/* The way up as a gradient of the red, drawn in SVG so its length needs no inline style. */}
        <svg
          role="progressbar"
          aria-label={next ? `Progress to ${next.name}` : 'Top tier reached'}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fill)}
          viewBox="0 0 100 6"
          preserveAspectRatio="none"
          className="h-1.5 w-full overflow-hidden rounded-full"
        >
          <defs>
            <linearGradient id={gradient} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="var(--color-accent)" stopOpacity="0.45" />
              <stop offset="1" stopColor="var(--color-accent-hi)" />
            </linearGradient>
          </defs>
          <rect width="100" height="6" className="fill-fill-3" />
          <rect width={Math.max(fill, 1)} height="6" fill={`url(#${gradient})`} className="grow-rect" />
        </svg>
      </div>
    </section>
  );
}
