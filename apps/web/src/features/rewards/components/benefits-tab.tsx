'use client';

import { Pill } from '@/components/ui/pill';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import type { Rewards } from '@/internal/schemas/private';
import { cn } from '@/lib/cn';
import { formatDay, formatUsdCents, formatUsdWhole } from '@/lib/format';
import { CATEGORY_LABEL, feeText, multiplierText, percentText, roman } from '../model/labels';
import { referralShare, tierRate } from '../model/tiers';
import { Card, ColumnHead, OWN_ROW, PointsMark, Row, YouTag } from './card';

const isZero = (text: string) => /^0(\.0+)?$/.test(text);
const volume = (text: string) => (isZero(text) ? '$0' : (formatUsdWhole(Number(text)) ?? '—'));
const dayOf = (seconds: number) => formatDay(new Date(seconds * 1000).toISOString().slice(0, 10)) ?? '—';

/** Every tier as a row: what reaches it and the three things it sets, the user's own marked (ADR-0188). */
function Tiers({ data }: { data: Rewards }) {
  return (
    <Card title="Tiers" aside={<span className="num text-fg-dim text-meta">{data.tiers.length}</span>}>
      <div className="overflow-x-auto px-1 pb-2">
        <table aria-label="Tiers" className="w-full min-w-150 border-collapse">
          <thead>
            <tr>
              <ColumnHead>Tier</ColumnHead>
              <ColumnHead>Volume</ColumnHead>
              <ColumnHead>Swap fee off</ColumnHead>
              <ColumnHead>Cashback</ColumnHead>
              <ColumnHead right>Points</ColumnHead>
            </tr>
          </thead>
          <tbody>
            {data.tiers.map((tier) => {
              const own = tier.level === data.me.tier;
              const reached = tier.level <= data.me.tier;
              return (
                <tr
                  key={tier.level}
                  aria-current={own ? 'step' : undefined}
                  className={cn('h-14 transition-colors hover:bg-fill-1', own && OWN_ROW)}
                >
                  <td className="px-4">
                    <span className="flex items-center gap-3">
                      <span className="num w-6 text-fg-dim">{roman(tier.level)}</span>
                      <span className={cn('font-medium', reached ? 'text-white' : 'text-fg-soft')}>{tier.name}</span>
                      {own ? <YouTag /> : null}
                    </span>
                  </td>
                  <td className="num px-4 text-fg-soft">{volume(tier.volumeUsd)}</td>
                  <td className="px-4">
                    <Pill tone={own ? 'accent' : reached ? 'neutral' : 'quiet'}>
                      {isZero(tier.swapFeeDiscountPercent) ? 'None' : percentText(tier.swapFeeDiscountPercent)}
                    </Pill>
                  </td>
                  <td className="px-4">
                    <Pill tone={own ? 'accent' : reached ? 'neutral' : 'quiet'}>
                      {percentText(tier.cashbackPercent)}
                    </Pill>
                  </td>
                  <td className="px-4 text-right">
                    <Pill tone={own ? 'accent' : reached ? 'neutral' : 'quiet'}>
                      {multiplierText(tier.pointsMultiplier)}
                    </Pill>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/**
 * What the user pays (ADR-0186, ADR-0188), as a comparison first: a swap made on Invictus pays the swap fee of its
 * token's category and no platform fee; a zap pays the platform fee only, never a swap fee for the swap inside it. Then
 * the swap fee of each category at the user's tier, the base rate beside it when the tier takes a part off, and the
 * platform fee with the referred user's discount while it lasts.
 */
function Fees({ data }: { data: Rewards }) {
  const current = data.tiers.find((tier) => tier.level === data.me.tier);
  const discount = current?.swapFeeDiscountPercent ?? '0';
  const { platformFee, referredDiscount } = data;
  const discounted = referredDiscount.endsAt !== null && referredDiscount.endsAt > data.asOf;
  const none = (
    <Pill tone="quiet" words>
      None
    </Pill>
  );
  return (
    <Card title="Fees" aside={<span className="text-fg-dim text-meta">At your tier</span>}>
      <div className="px-1">
        <table aria-label="Fees by action" className="w-full border-collapse">
          <thead>
            <tr>
              <ColumnHead>Fee</ColumnHead>
              <ColumnHead right>Swap on Invictus</ColumnHead>
              <ColumnHead right>Zap</ColumnHead>
            </tr>
          </thead>
          <tbody>
            <tr className="h-12 transition-colors hover:bg-fill-1">
              <td className="px-4 text-fg">Swap fee</td>
              <td className="px-4 text-right">
                <Pill words>By token</Pill>
              </td>
              <td className="px-4 text-right">{none}</td>
            </tr>
            <tr className="h-12 transition-colors hover:bg-fill-1">
              <td className="px-4 text-fg">Platform fee</td>
              <td className="px-4 text-right">{none}</td>
              <td className="px-4 text-right">
                <Pill tone={discounted ? 'accent' : 'neutral'}>{feeText(platformFee.percent)}</Pill>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="px-5 pt-2 pb-3 text-fg-dim text-meta">
        The swap fee applies only when you swap through Invictus. A zap pays the platform fee alone, on open and on
        close, at least {formatUsdCents(platformFee.minimumUsd) ?? '—'}
        {discounted && referredDiscount.endsAt !== null
          ? `; ${percentText(referredDiscount.percent)} off until ${dayOf(referredDiscount.endsAt)}, by your referral.`
          : '.'}
      </p>
      {/* The swap fee of each category in a grid, so the card stays as short as the column beside it allows. */}
      <div className="border-line-soft border-t px-5 pt-3 text-fg-dim text-meta">Swap fee by token</div>
      <ul aria-label="Swap fee by token category" className="grid grid-cols-3 gap-x-4 px-5 pb-2">
        {data.swapFees.map(({ category, bps }) => {
          const base = feeText((bps / 100).toFixed(2));
          const yours = feeText(tierRate(bps, discount));
          return (
            <li key={category} className="flex min-h-13 flex-col justify-center gap-0.5 py-2">
              <Tooltip content={CATEGORY_LABEL[category].rule}>
                <span className="w-fit truncate text-fg-dim text-meta">{CATEGORY_LABEL[category].name}</span>
              </Tooltip>
              <span className="flex items-baseline gap-1.5">
                <span className="num text-white">{yours}</span>
                {yours === base ? null : <s className="num text-fg-dim text-meta">{base}</s>}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * The levels of the referral share of the referred users' platform fees (ADR-0188): the referred volume of the last
 * 30 days that reaches each, and its share. The level the user's share comes from now is marked as theirs: a beta
 * seat's while it lasts, with the level their volume has earned tagged beside it. Then the indirect share, what a
 * referred user gets, and the cap on them all.
 */
function ReferralSteps({ data }: { data: Rewards }) {
  const share = referralShare(data.referral, data.referralTiers, data.asOf);
  const { beta } = data.referral;
  // The beta seat holds a level's share (ADR-0188: level 6); the row of that share is the one the user stands on.
  const active = share.beta
    ? (data.referralTiers.find((step) => step.sharePercent === share.sharePercent)?.level ?? data.referral.tier)
    : data.referral.tier;
  return (
    <Card title="Referral share" className="h-full">
      <div className="overflow-x-auto px-1 pb-2">
        <table aria-label="Referral share" className="w-full border-collapse">
          <thead>
            <tr>
              <ColumnHead>Level</ColumnHead>
              <ColumnHead>Referred volume, 30d</ColumnHead>
              <ColumnHead right>Share</ColumnHead>
            </tr>
          </thead>
          <tbody>
            {data.referralTiers.map((step) => {
              const own = step.level === active;
              const earned = share.beta && step.level === data.referral.tier;
              const reached = step.level <= active;
              return (
                <tr key={step.level} className={cn('h-12 transition-colors hover:bg-fill-1', own && OWN_ROW)}>
                  <td className="px-4">
                    <span className="flex items-center gap-2">
                      <span className={cn('num', reached ? 'text-white' : 'text-fg-dim')}>{roman(step.level)}</span>
                      {own ? <YouTag /> : null}
                      {own && share.beta ? <Tag tone="own">Beta</Tag> : null}
                      {earned ? <Tag>Earned</Tag> : null}
                    </span>
                  </td>
                  <td className="num px-4 text-fg-soft">
                    {step.volumeUsd === null
                      ? 'Partnership'
                      : isZero(step.volumeUsd)
                        ? 'On joining'
                        : volume(step.volumeUsd)}
                  </td>
                  <td className="px-4 text-right">
                    <Pill tone={own ? 'accent' : reached ? 'neutral' : 'quiet'}>{percentText(step.sharePercent)}</Pill>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col border-line-soft border-t">
        {share.beta && beta ? (
          <Row
            label="Beta seat"
            under={`Until ${dayOf(beta.endsAt)}, then level ${roman(data.referral.tier)} by your referred volume`}
          >
            <Pill tone="accent">{percentText(beta.sharePercent)}</Pill>
          </Row>
        ) : null}
        <Row label="Indirect" under="Of the platform fees of their own referrals">
          <Pill>{percentText(data.indirectSharePercent)}</Pill>
        </Row>
        <Row
          label="Friends you refer"
          under={`Off their platform fee for ${data.referredDiscount.days} days from joining`}
        >
          <Pill tone="accent">{percentText(data.referredDiscount.percent)}</Pill>
        </Row>
      </div>
      <p className="px-5 py-4 text-fg-dim text-meta">
        Shares are of the platform fee before any discount; swap fees pay none. The discount, the shares and cashback
        together never take more than {percentText(data.rewardsCapPercent)} of one fee.
      </p>
    </Card>
  );
}

/** How points are earned (D58), one row each, the rule in a pill. */
function Earning({ data }: { data: Rewards }) {
  const current = data.tiers.find((tier) => tier.level === data.me.tier);
  const { pointRules } = data;
  return (
    <Card title="Points" className="flex-1">
      <div className="flex flex-col">
        <Row label="Trading" under="Per $0.01 of fees you pay">
          <Pill>
            <PointsMark className="size-3" />
            {pointRules.pointsPerCent}
          </Pill>
        </Row>
        <Row label="Your multiplier" under={current?.name}>
          <Pill tone="accent">{current ? multiplierText(current.pointsMultiplier) : '—'}</Pill>
        </Row>
        <Row label="Direct referrals" under="Of their trading points">
          <Pill>{percentText(pointRules.referralSharePercent.direct)}</Pill>
        </Row>
        <Row label="Indirect referrals" under="Of their trading points">
          <Pill>{percentText(pointRules.referralSharePercent.indirect)}</Pill>
        </Row>
        <Row label="Quests" under="Once, when a quest is done">
          <Pill tone="quiet" words>
            Bonus
          </Pill>
        </Row>
      </div>
      <p className="px-5 py-4 text-fg-dim text-meta">Points have no money value and are not a token.</p>
    </Card>
  );
}

/**
 * Benefits (owner, 2026-10-15; the fees and rewards of ADR-0186 and ADR-0188, owner 2026-10-23), in cards drawn as the
 * Activity card of Profile: the tiers, then the fees and how points are earned beside the steps of the referral share.
 * Every rate, multiplier and share is the stored setting the API sent.
 */
export function BenefitsTab({ data }: { data: Rewards }) {
  return (
    <div className="flex flex-col gap-4">
      <Tiers data={data} />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <Fees data={data} />
          <Earning data={data} />
        </div>
        <ReferralSteps data={data} />
      </div>
    </div>
  );
}
