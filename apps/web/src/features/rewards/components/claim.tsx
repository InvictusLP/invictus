'use client';

import { claimSchema } from '@invictus/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { ApiError, post } from '@/api';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/ui/pill';
import { notices } from '@/components/ui/toast';
import { useHidden, useWallets } from '@/features/portfolio';
import type { Rewards } from '@/internal/schemas/private';
import { formatUsdCents, shortAddress } from '@/lib/format';
import { useAccountId } from '@/providers/auth';
import { claimOf } from '../model/tiers';
import { Card, Row } from './card';

/** Rewards are paid on Solana only (owner, 2026-10-28), to a Solana wallet of the account. */
const PAYOUT_CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';

/**
 * The claim of everything earned at once, cashback and referral credit together (decision D7: from $25), sent with
 * one click and no preview (owner, 2026-10-15): it moves nothing the user could lose, only asks the treasury for a
 * payout (D51), through `POST /v1/me/rewards/claims`. The button turns into a turning ring with "Claiming" until the
 * API answers; the balance and the claims are then read again, so they show what the API holds.
 */
function useClaim(data: Rewards) {
  const account = useAccountId();
  const client = useQueryClient();
  const wallets = useWallets();
  const [busy, setBusy] = useState(false);
  const pendingKey = useRef<string | null>(null);
  const receiver = wallets.data?.wallets.find((wallet) => wallet.family === 'solana') ?? null;
  const claim = claimOf(data.claimable, data.claimMinimumUsd);
  const total = formatUsdCents(claim.totalUsd) ?? '';
  const start = async () => {
    if (busy || !claim.ready || receiver === null) return;
    pendingKey.current ??= `claim-${crypto.randomUUID()}`;
    const id = pendingKey.current;
    setBusy(true);
    notices.actionPending('Claiming rewards', id);
    try {
      const made = await post('/v1/me/rewards/claims', { chain: PAYOUT_CHAIN }, claimSchema, { idempotencyKey: id });
      pendingKey.current = null;
      notices.actionConfirmed(
        `Claimed ${formatUsdCents(made.amountUsd) ?? total}, payout pending`,
        id,
        `On Solana to ${shortAddress(made.wallet)}`,
      );
      if (account !== null) void client.invalidateQueries({ queryKey: ['me', account, 'rewards'] });
    } catch (cause) {
      if (cause instanceof ApiError && cause.kind === 'rejected') pendingKey.current = null;
      const reason = cause instanceof ApiError ? (cause.reason ?? cause.message) : 'The claim did not go through.';
      notices.actionFailed('Rewards were not claimed', reason, id);
    } finally {
      setBusy(false);
    }
  };
  return { ...claim, total, busy, receiver, start };
}

/** The sign of an amount the user receives: a plus before what is more than nothing, and none before nothing. */
const plus = (usd: string) => (/^0*(\.0*)?$/.test(usd) ? '' : '+');

type ClaimProps = { data: Rewards };

/**
 * The claim, as a card of rows (owner, 2026-10-15): the two balances and their total, each in a pill, and one wide red
 * button. Below the minimum (D7) the button rests and says how much is missing.
 */
export function ClaimCard({ data }: ClaimProps) {
  const { mask } = useHidden();
  const claim = useClaim(data);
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
        <Row label="Total" under={<span className="num">Paid on Solana</span>}>
          <Pill tone="accent" strong>
            {plus(claim.totalUsd)}
            {mask(formatUsdCents(claim.totalUsd))}
          </Pill>
        </Row>
      </div>
      <div className="p-4">
        {claim.receiver === null ? (
          <span className="flex h-10 items-center justify-center rounded-full bg-fill-2 text-fg-soft">
            A Solana wallet receives the claim
          </span>
        ) : claim.ready || claim.busy ? (
          <Button
            variant="commit"
            size="full"
            aria-busy={claim.busy}
            aria-disabled={claim.busy}
            onClick={() => void claim.start()}
          >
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
