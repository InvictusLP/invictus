'use client';

import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/ui/pill';
import { Tooltip } from '@/components/ui/tooltip';
import { useCopied } from '@/hooks/use-copied';
import type { RewardClaim, Rewards } from '@/internal/schemas/private';
import { copyText } from '@/lib/copy';
import { formatDay } from '@/lib/format';
import { feeText, multiplierText, percentText, roman, tierOf } from '../model/labels';
import { Card, Row, SectionTitle } from './card';
import { ClaimCard } from './claim';
import { EditCode } from './edit-code';
import { Friends } from './friends';
import { Quests } from './quests';
import { Standing } from './standing';

const dayOf = (seconds: number) => formatDay(new Date(seconds * 1000).toISOString().slice(0, 10)) ?? '—';

/** The referral link to the clipboard, as the reference's light "Share referral"; it turns into a check. */
function ShareLink({ link, label = 'Share referral' }: { link: string; label?: string }) {
  const { copied, run } = useCopied(() => copyText(link, 'Link'));
  return (
    <Tooltip content={`Copy ${link}`}>
      <Button variant="commit" size="md" onClick={() => void run()}>
        {copied ? <Check aria-hidden /> : null}
        {copied ? 'Copied' : label}
      </Button>
    </Tooltip>
  );
}

/** The user's tier: what it sets, one row each, the figure in a pill. */
function TierCard({ data }: { data: Rewards }) {
  const { current } = tierOf(data.tiers, data.me.tier);
  const { endsAt } = data.referredDiscount;
  const discounted = endsAt !== null && endsAt > data.asOf;
  return (
    <Card
      title={current?.name ?? 'Your tier'}
      className="h-full"
      aside={
        <span className="num text-fg-dim text-meta">
          {roman(data.me.tier)} / {roman(data.tiers.length)}
        </span>
      }
    >
      {current ? (
        <div className="flex flex-col">
          <Row label="Swap fee off" under="Swaps on Invictus only">
            <Pill>
              {/^0(\.0+)?$/.test(current.swapFeeDiscountPercent) ? 'None' : percentText(current.swapFeeDiscountPercent)}
            </Pill>
          </Row>
          <Row label="Cashback" under="Of your platform fees">
            <Pill>{percentText(current.cashbackPercent)}</Pill>
          </Row>
          <Row
            label="Platform fee"
            under={
              discounted && endsAt !== null
                ? `Zaps only, ${percentText(data.referredDiscount.percent)} off until ${dayOf(endsAt)}`
                : 'Zaps only, every tier'
            }
          >
            <Pill tone={discounted ? 'accent' : 'neutral'}>{feeText(data.platformFee.percent)}</Pill>
          </Row>
          <Row label="Points">
            <Pill tone="accent">{multiplierText(current.pointsMultiplier)}</Pill>
          </Row>
        </div>
      ) : (
        <p className="px-5 pb-5 text-fg-dim">Unknown tier</p>
      )}
    </Card>
  );
}

type ProfileTabProps = {
  data: Rewards;
  onClaimed: (claim: RewardClaim) => void;
};

/**
 * Profile, after the reference screen the owner gave (2026-10-15): the user centred with their standing, then "Claim"
 * with the tier, the claim and the quests as three cards, then "Activity" with the people referred.
 */
export function ProfileTab({ data, onClaimed }: ProfileTabProps) {
  const { code, link, changeableAt } = data.referral;
  return (
    <div className="flex flex-col gap-9">
      <Standing
        data={data}
        code={code}
        actions={
          <>
            <EditCode code={code} changeableAt={changeableAt} />
            <ShareLink link={link} />
          </>
        }
      />
      <section aria-label="Claim" className="flex flex-col gap-4">
        <SectionTitle>Claim</SectionTitle>
        <div className="grid gap-4 lg:grid-cols-3">
          <TierCard data={data} />
          <ClaimCard data={data} onClaimed={onClaimed} />
          <Quests data={data} />
        </div>
      </section>
      <section aria-label="Activity" className="flex flex-col gap-4">
        <SectionTitle>Activity</SectionTitle>
        <Friends count={data.referral.userCount} asOf={data.asOf} />
      </section>
      <p className="text-center text-fg-dim text-meta">Points have no money value and are not a token.</p>
    </div>
  );
}
