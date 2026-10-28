'use client';

import { LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/ui/pill';
import { useBusy, useSendOperation } from '@/features/actions';
import { useHidden } from '@/features/portfolio';
import type { RewardClaim, Rewards } from '@/internal/schemas/private';
import { formatUsdCents, shortAddress } from '@/lib/format';
import { claimOf } from '../model/tiers';
import { Card, Row } from './card';

/** What a claim acts on: the account's rewards as a whole. */
const REWARDS = 'account:rewards';

/**
 * The claim of everything earned at once, cashback and referral credit together (decision D7: from $25), sent with
 * one click and no preview (owner, 2026-10-15): it moves nothing the user could lose, only asks the treasury for a
 * payout (D51). The button turns into a turning ring with "Claiming", with no amount (owner, 2026-10-15), as is the
 * pending toast, until the API says how it ended; the confirmation then names the amount, and the payout shows as
 * pending until the chain proves it.
 */
function useClaim(data: Rewards, onClaimed: (claim: RewardClaim) => void) {
  const send = useSendOperation();
  const busy = useBusy(REWARDS, 'claim-rewards') !== null;
  const claim = claimOf(data.claimable, data.claimMinimumUsd);
  const total = formatUsdCents(claim.totalUsd) ?? '';
  const start = () => {
    if (busy || !claim.ready) return;
    void send({
      kind: 'claim-rewards',
      subjects: [REWARDS],
      chain: null,
      summary: `Claim ${total}`,
      progress: 'Claiming rewards',
      done: `Claimed ${total}, payout pending`,
      onConfirmed: () =>
        onClaimed({
          id: `claim-local-${Date.now()}`,
          at: Math.floor(Date.now() / 1000),
          amountUsd: claim.totalUsd,
          wallet: data.profile.wallet,
          state: 'pending',
          txHash: null,
        }),
    });
  };
  return { ...claim, total, busy, start };
}

/** The sign of an amount the user receives: a plus before what is more than nothing, and none before nothing. */
const plus = (usd: string) => (/^0*(\.0*)?$/.test(usd) ? '' : '+');

type ClaimProps = { data: Rewards; onClaimed: (claim: RewardClaim) => void };

/**
 * The claim, as a card of rows (owner, 2026-10-15): the two balances and their total, each in a pill, and one wide red
 * button. Below the minimum (D7) the button rests and says how much is missing.
 */
export function ClaimCard({ data, onClaimed }: ClaimProps) {
  const { mask } = useHidden();
  const claim = useClaim(data, onClaimed);
  return (
    <Card title="Claim" className="h-full">
      <div className="flex flex-1 flex-col">
        <Row label="Cashback">
          <Pill>
            {plus(data.claimable.cashbackUsd)}
            {mask(formatUsdCents(data.claimable.cashbackUsd))}
          </Pill>
        </Row>
        <Row label="Referral">
          <Pill>
            {plus(data.claimable.referralUsd)}
            {mask(formatUsdCents(data.claimable.referralUsd))}
          </Pill>
        </Row>
        <Row label="Total" under={<span className="num">To {shortAddress(data.profile.wallet)}</span>}>
          <Pill tone="accent" strong>
            {plus(claim.totalUsd)}
            {mask(formatUsdCents(claim.totalUsd))}
          </Pill>
        </Row>
      </div>
      <div className="p-4">
        {claim.ready || claim.busy ? (
          <Button variant="commit" size="full" aria-busy={claim.busy} aria-disabled={claim.busy} onClick={claim.start}>
            {claim.busy ? (
              <>
                <LoaderCircle aria-hidden className="animate-spin" />
                Claiming
              </>
            ) : (
              'Claim'
            )}
          </Button>
        ) : (
          <span className="num flex h-10 items-center justify-center rounded-full bg-fill-2 text-fg-soft">
            {mask(formatUsdCents(claim.shortUsd))} to go
          </span>
        )}
      </div>
    </Card>
  );
}
