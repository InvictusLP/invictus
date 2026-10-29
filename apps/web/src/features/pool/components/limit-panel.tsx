'use client';

import { addRatios, createRatio, formatRatio } from '@invictus/core';
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { ActionDialog, type ActionSpec, useBusy, useSendSpec } from '@/features/actions';
import type { OperationRequest } from '@/internal/schemas/private';
import type { PoolDetail, PoolPathIdentity } from '@/internal/schemas/public';
import { cn } from '@/lib/cn';
import { formatPrice, formatTokenAmount, formatUsd } from '@/lib/format';
import { shownNumber } from '@/lib/measured';
import { typedUnits } from '@/lib/units';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { useBalances } from '../hooks/use-balances';
import { amountText } from '../model/deposit';
import { limitAmounts } from '../model/limit';
import { poolSubject } from '../model/listed';
import { AmountRow, CHIP, decimalText, FIELD, FIELD_INPUT, FieldFoot, FieldHead, TokenBadge } from './deposit-fields';

type Side = 'buy' | 'sell';
type Target = 'price' | 'market-cap';

const SIDES = [
  { value: 'buy', label: 'Buy', tint: 'pos' },
  { value: 'sell', label: 'Sell', tint: 'neg' },
] as const;
const TARGETS = [
  { value: 'price', label: 'Price' },
  { value: 'market-cap', label: 'MC' },
] as const;
const CHIPS = [25, 50, 75, 100] as const;
/** How far from now the quick targets sit: below for a buy, above for a sell. */
const STEPS = [5, 10, 25] as const;

/** A target as an exact decimal: four significant figures for a price, whole dollars for a market cap. */
const targetText = (value: number, target: Target) =>
  target === 'market-cap'
    ? String(Math.round(value))
    : value.toFixed(Math.min(18, Math.max(2, 3 - Math.floor(Math.log10(value)))));
const DECIMAL = /^\d+(\.\d+)?$/;

/**
 * The Limit tab of the workstation's right card (owner, 2026-10-22): a limit order of the pool's base token, bought
 * below or sold above where it trades now, at a price or at a market cap. The amount is what is paid (the quote token
 * for a buy, the base token for a sell); the order rests until the target is reached, and shows in Orders until then.
 * One red button opens the preview, or sends at once when "Review before sending" is off; the demo signer sends
 * nothing.
 */
export function LimitPanel({
  identity,
  detail,
  onReview,
  onSignIn,
}: {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  /** Where the preview opens instead of the panel's own dialog: the bottom sheet on a phone. */
  onReview?: (spec: ActionSpec) => void;
  onSignIn?: () => void;
}) {
  const preferences = usePreferences();
  const auth = useAuth();
  const sendSpec = useSendSpec();
  const sending = useBusy(poolSubject(identity), 'limit-order');
  const { pool } = detail;
  const balances = useBalances(pool.identity.chain);
  const [side, setSide] = useState<Side>('buy');
  const [target, setTarget] = useState<Target>('price');
  const [amount, setAmount] = useState('');
  const [at, setAt] = useState('');
  const [review, setReview] = useState<ActionSpec | null>(null);

  const now = shownNumber(target === 'price' ? pool.priceUsd : pool.marketCapUsd);
  const pays = side === 'buy' ? pool.quote : pool.base;
  const gets = side === 'buy' ? pool.base : pool.quote;
  const held = balances.of(pays.symbol);
  const typed = Number(amount);
  const goal = DECIMAL.test(at) ? Number(at) : 0;
  const amounts = limitAmounts({
    side,
    target,
    amount,
    at,
    priceUsd: pool.priceUsd,
    marketCap: pool.marketCapUsd,
    quoteUsd: detail.quotePriceUsd,
  });
  // The estimates are cut to 36 decimal places only for display. The operation's value rounds to the nearest cent.
  const fillPrice = amounts ? formatRatio(amounts.fillPrice, 36, 'toward-zero') : null;
  const receives = amounts ? formatRatio(amounts.receives, 36, 'toward-zero') : null;
  const valueUsd = amounts ? formatRatio(addRatios(amounts.valueUsd, createRatio(1n, 200n)), 2, 'floor') : null;
  const away = goal > 0 && now ? ((goal - now) / now) * 100 : null;
  // A buy above the price, or a sell below it, would fill at once: that is a swap, not an order.
  const wrongSide = away !== null && (side === 'buy' ? away >= 0 : away <= 0);
  const short = balances.status === 'ready' && typed > (held?.amount ?? 0) + 1e-9;
  const word = target === 'price' ? 'price' : 'market cap';
  const show = (value: number) =>
    target === 'price'
      ? `$${formatPrice(targetText(value, target)) ?? value}`
      : (formatUsd(String(Math.round(value))) ?? '—');

  const send = () => {
    if (receives === null || fillPrice === null || valueUsd === null || wrongSide || short) return;
    const verb = side === 'buy' ? 'Buy' : 'Sell';
    const paid = `${formatTokenAmount(amount) ?? amount} ${pays.symbol}`;
    const got = `${formatTokenAmount(receives) ?? receives} ${gets.symbol}`;
    const where = `${word} ${show(goal)}`;
    // The amount paid in its token's base units; the target the price it means, whatever it was typed as (GAP-028).
    const units = typedUnits(amount, pays.decimals);
    const wallet = balances.walletId;
    const request: OperationRequest | null =
      wallet && units !== null && units !== '0'
        ? {
            kind: 'limit-order',
            pool: pool.identity,
            wallet,
            side,
            amount: units,
            target: { basis: 'price', atUsd: fillPrice },
            inputBasis: target,
            expiresAt: null,
          }
        : null;
    const spec: ActionSpec = {
      title: `Limit ${side} ${pool.base.symbol}`,
      fields: () => [],
      rows: () => [
        { label: 'You pay', value: paid },
        { label: 'You receive', value: `≈ ${got}` },
        { label: `Target ${word}`, value: `${show(goal)} (${away?.toFixed(1)}% from now)` },
        { label: 'Fills', value: `When ${pool.base.symbol} reaches the target; open until then` },
      ],
      blocked: () =>
        request === null ? 'There is no wallet of this chain, or no amount, to place the order with' : null,
      commit: () => `Place limit ${side}`,
      progress: () => `Placing a limit ${side} of ${pool.base.symbol}`,
      done: () => `${verb} order placed at ${where}`,
      operation: () => request ?? [],
    };
    if (preferences.confirmTransactions) return onReview ? onReview(spec) : setReview(spec);
    void sendSpec(spec);
  };

  const action = sending
    ? { label: sending.progress, run: () => {}, disabled: true, busy: true }
    : auth.status === 'signed-out'
      ? { label: 'Sign in to place an order', run: onSignIn ?? auth.signIn, disabled: false }
      : auth.status === 'loading'
        ? { label: 'Reading your session', run: () => {}, disabled: true }
        : now === null
          ? { label: `The ${word} is not known`, run: () => {}, disabled: true }
          : !(typed > 0)
            ? { label: 'Enter an amount', run: () => {}, disabled: true }
            : short
              ? { label: `Not enough ${pays.symbol}`, run: () => {}, disabled: true }
              : !(goal > 0)
                ? { label: `Enter a target ${word}`, run: () => {}, disabled: true }
                : wrongSide
                  ? {
                      label: side === 'buy' ? 'Set a target below now' : 'Set a target above now',
                      run: () => {},
                      disabled: true,
                    }
                  : amounts === null
                    ? { label: 'Exact prices are not available', run: () => {}, disabled: true }
                    : { label: `Place limit ${side}`, run: send, disabled: false };

  const pick = (next: Side) => {
    setSide(next);
    setAt('');
    setAmount('');
  };
  const pickTarget = (next: Target) => {
    setTarget(next);
    setAt('');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
        <Segmented aria-label="Order side" tone="mode" stretch value={side} onValueChange={pick} options={SIDES} />

        <section aria-label="Target" className="flex flex-col gap-1.5">
          <FieldHead label={`${side === 'buy' ? 'Buy' : 'Sell'} when ${pool.base.symbol} ${word} reaches`}>
            <button
              type="button"
              className="num text-fg-dim transition-colors duration-200 ease-ui hover:text-white"
              onClick={() => now !== null && setAt(targetText(now, target))}
              disabled={now === null}
            >
              Now <span className="text-fg-soft">{now !== null ? show(now) : '—'}</span>
            </button>
          </FieldHead>
          <div className={cn(FIELD, wrongSide && 'inset-ring-neg/50 focus-within:inset-ring-neg/70')}>
            <div className="flex items-center gap-3">
              <span className="flex min-w-0 flex-1 items-center gap-1">
                <span aria-hidden className="num font-semibold text-fg-dim text-title">
                  $
                </span>
                <input
                  aria-label={`Target ${word} in US dollars`}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.0"
                  value={at}
                  onChange={(event) => setAt(decimalText(event.target.value))}
                  className={FIELD_INPUT}
                />
              </span>
              <Segmented aria-label="Target by" value={target} onValueChange={pickTarget} options={TARGETS} />
            </div>
            <FieldFoot
              aside={
                <span className="flex gap-1">
                  {STEPS.map((step) => (
                    <button
                      key={step}
                      type="button"
                      className={CHIP}
                      disabled={now === null}
                      onClick={() =>
                        now !== null && setAt(targetText(now * (1 + (side === 'buy' ? -step : step) / 100), target))
                      }
                    >
                      {side === 'buy' ? '−' : '+'}
                      {step}%
                    </button>
                  ))}
                </span>
              }
            >
              {away === null ? (
                `Set ${side === 'buy' ? 'below' : 'above'} now`
              ) : (
                <span className={cn('num', wrongSide && 'text-neg')}>
                  {`${Math.abs(away).toFixed(1)}% ${away < 0 ? 'below' : 'above'} now${wrongSide ? ', fills at once: use Swap' : ''}`}
                </span>
              )}
            </FieldFoot>
          </div>
        </section>

        <AmountRow
          label={side === 'buy' ? 'You pay' : 'You sell'}
          name={`Amount of ${pays.symbol} to ${side === 'buy' ? 'pay' : 'sell'}`}
          token={pays}
          value={amount}
          onChange={setAmount}
          balance={held?.amount ?? null}
          worth={valueUsd !== null ? Number(valueUsd) : null}
          error={short ? `Not enough ${pays.symbol}` : null}
          chips={balances.status === 'ready' && (held?.amount ?? 0) > 0 ? CHIPS : []}
          onChip={(percent) => held && setAmount(amountText((held.amount * percent) / 100))}
        />

        <section aria-label="Order" className="flex flex-col gap-1.5">
          <FieldHead label="You receive when it fills" />
          <div className={FIELD}>
            <div className="flex items-center gap-3">
              <span
                key={receives ?? 'none'}
                className={cn(
                  'num flex h-9 min-w-0 flex-1 animate-roll-up items-center truncate font-semibold text-title',
                  receives === null ? 'text-fg-faint' : 'text-white',
                )}
              >
                {receives !== null ? (formatTokenAmount(receives) ?? receives) : '0.0'}
              </span>
              <TokenBadge token={gets} />
            </div>
            <FieldFoot>
              {fillPrice !== null
                ? `At ${pool.base.symbol} $${formatPrice(fillPrice) ?? fillPrice}, rests in Orders until then`
                : 'Rests in Orders until it fills'}
            </FieldFoot>
          </div>
        </section>
      </div>

      <footer className="flex shrink-0 flex-col gap-2 border-line border-t p-4">
        <Button
          variant="commit"
          size="full"
          disabled={action.disabled}
          aria-busy={'busy' in action}
          onClick={action.run}
        >
          {'busy' in action ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
          {action.label}
        </Button>
      </footer>
      {review ? <ActionDialog spec={review} open onOpenChange={(open) => !open && setReview(null)} /> : null}
    </div>
  );
}
