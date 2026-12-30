'use client';

import type { OperationRequest, PoolDetail, PoolPathIdentity, SwapQuote } from '@invictus/schemas';
import { ArrowDownUp, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, errorCase } from '@/api';
import { MeasuredValue } from '@/components/states/measured-value';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ActionDialog, type ActionSpec, useSendSpec } from '@/features/actions/components/action-dialog';
import { useBusy } from '@/features/actions/hooks/use-operations';
import { useReturnFocus } from '@/hooks/use-return-focus';
import { cn } from '@/lib/cn';
import { formatPrice } from '@/lib/format';
import { isExact, shownNumber, shownText, shownValue } from '@/lib/measured';
import { speedOf } from '@/lib/preference-values';
import { tokenAmountText, tokensText, typedUnits, unitsShort, unitsText } from '@/lib/units';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { useBalances } from '../hooks/use-balances';
import { useSwapQuote } from '../hooks/use-swap-quote';
import { useTokenList } from '../hooks/use-token-list';
import { amountText } from '../model/deposit';
import { impactBlocked } from '../model/deposit-preview';
import { poolSubject } from '../model/listed';
import { sumOf } from '../model/prices';
import { acknowledgementOf } from '../model/unverified';
import { AmountRow, FIELD, FieldFoot, FieldHead, TokenBadge, type TradeAction, TradeFooter } from './deposit-fields';
import { CATEGORY_WORD, cents, Freshness, Line, QuoteSkeleton, SlippageLine, UpdatingBar } from './quote-view';
import { RouteCard } from './route-card';
import { type SwapToken, sameToken, swapTokenOf, TokenPicker } from './token-picker';

const CHIPS = [25, 50, 75, 100] as const;

/** Why the settings stop a swap from being sent, in words, or null (Settings: fee limit and price impact). */
const limitedBy = (quote: SwapQuote, preferences: ReturnType<typeof usePreferences>): string | null => {
  const network = quote.fees.networkUsd;
  if (preferences.maxGasUsd !== 'off') {
    if (!isExact(network)) return 'The network fee is not exact, so your gas limit cannot be checked (Settings, Gas)';
    if (Number(network.value) > Number(preferences.maxGasUsd))
      return `The network fee of ${cents(network.value)} is above your limit of $${preferences.maxGasUsd} (Settings, Gas)`;
  }
  return impactBlocked(quote.priceImpactPercent, preferences.priceImpactPercent);
};
/** Why a swap cannot be sent, in words, or null: no wallet to pay from, an unconfirmed token, or the settings. */
const blockedBy = (
  wallet: string | null,
  missing: string | null,
  quote: SwapQuote,
  preferences: ReturnType<typeof usePreferences>,
) =>
  wallet === null
    ? 'There is no wallet of this chain to swap from'
    : missing
      ? `${missing} is unverified: pick it again to confirm it`
      : limitedBy(quote, preferences);
/** A measured dollar figure to the cent, or a dash when there is none to show. */
const usdText = (value: Parameters<typeof shownText<string>>[0]) => shownText(value, cents) ?? '—';

/** What the swap form holds between tab changes: the tokens the user picked (null: the default) and the amount. */
export type SwapDraft = { pay: SwapToken | null; receive: SwapToken | null; amount: string };

/** A token of the swap as the API names it: its address, or `native` for the chain's coin. */
const refOf = (token: SwapToken) => token.address ?? 'native';

export const fromPool = (token: PoolDetail['pool']['base'], usd: number | null): SwapToken => ({
  symbol: token.symbol,
  name: token.name,
  address: token.address,
  logo: token.logo,
  decimals: token.decimals,
  usd,
});

/**
 * The Swap tab of the workstation's right card: one of the pool's two tokens sold for the other,
 * the side turned by the arrow between them. The amount is typed or filled from the balance; the quote (`GET
 * …/swap-quote`, a draft) gives what is received, the least at the user's slippage, the price, the saving of the
 * route Invictus found, and the fee and the network. One red button opens the preview, or sends at once when "Review
 * before sending" is off; the demo signer sends nothing. The same on every kind of pool: a swap does not depend on
 * how the pool places its liquidity.
 */
export function SwapPanel({
  identity,
  detail,
  draft,
  onDraftChange,
  onReview,
  onSignIn,
}: {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  draft?: SwapDraft;
  onDraftChange?: (draft: SwapDraft) => void;
  onReview?: (spec: ActionSpec) => void;
  onSignIn?: () => void;
}) {
  const preferences = usePreferences();
  const auth = useAuth();
  const sendSpec = useSendSpec();
  const sending = useBusy(poolSubject(identity), 'swap');
  const { pool } = detail;
  const chain = pool.identity.chain;
  const balances = useBalances(chain);
  // The registry of the chain, for the token paid by default.
  const registry = useTokenList(chain, '');
  const baseToken = fromPool(pool.base, shownNumber(pool.priceUsd));
  const quoteToken = fromPool(pool.quote, shownNumber(detail.quotePriceUsd));
  const [payPick, setPayPick] = useState<SwapToken | null>(draft?.pay ?? null);
  const [receivePick, setReceivePick] = useState<SwapToken | null>(draft?.receive ?? null);
  const [amount, setAmount] = useState(draft?.amount ?? '');
  const [picking, setPicking] = useState<'pay' | 'receive' | null>(null);
  // Confirmations stay in this panel, grouped by chain with lowercase token addresses.
  const [confirmed, setConfirmed] = useState<Partial<Record<string, ReadonlySet<string>>>>({});
  const confirmedOnChain = confirmed[chain] ?? new Set<string>();
  const [review, setReview] = useState<ActionSpec | null>(null);
  useReturnFocus(review !== null || picking !== null);
  useEffect(() => {
    onDraftChange?.({ pay: payPick, receive: receivePick, amount });
  }, [payPick, receivePick, amount, onDraftChange]);
  const receive = receivePick ?? baseToken;
  // Paid by default: of every token of the registry and the pool's quote token, the one the
  // wallet holds the most of by value, never the token received.
  const worthHeld = (token: SwapToken) => {
    const holding = balances.of(token.symbol);
    return (holding?.amount ?? 0) * (holding?.priceUsd ?? token.usd ?? 0);
  };
  const richest = [quoteToken, ...(registry.data?.tokens ?? []).map(swapTokenOf)]
    .filter((token) => !sameToken(token, receive) && token.symbol !== receive.symbol)
    .reduce<SwapToken | null>((best, token) => (best && worthHeld(best) >= worthHeld(token) ? best : token), null);
  const pay = payPick ?? richest ?? (sameToken(quoteToken, receive) ? baseToken : quoteToken);
  const held = balances.of(pay.symbol);
  const receiveHeld = balances.of(receive.symbol);
  /** A token chosen for one side; the token of the other side takes this one's place, so the two never match. */
  const choose = (side: 'pay' | 'receive', token: SwapToken, unverified = false) => {
    if (unverified && token.address) {
      const address = token.address.toLowerCase();
      setConfirmed((previous) => ({
        ...previous,
        [chain]: new Set([...(previous[chain] ?? []), address]),
      }));
    }
    const other = side === 'pay' ? receive : pay;
    const current = side === 'pay' ? pay : receive;
    if (sameToken(token, other)) {
      setPayPick(side === 'pay' ? token : current);
      setReceivePick(side === 'pay' ? current : token);
    } else if (side === 'pay') setPayPick(token);
    else setReceivePick(token);
    setPicking(null);
  };
  const typed = Number(amount);
  // What is sent: the typed amount in the paid token's base units.
  const units = typedUnits(amount, pay.decimals);
  const sendable = typed > 0 && units !== null && units !== '0';
  const amountError = amount.trim() !== '' && !sendable ? 'Enter an amount' : null;
  const payUsd = held?.priceUsd ?? pay.usd;

  const closed = detail.liquidity === 'none';
  const query =
    !closed && sendable
      ? {
          pay: refOf(pay),
          receive: refOf(receive),
          amount: units,
          slippage: preferences.swapSlippagePercent,
          speed: speedOf(preferences.priority),
        }
      : null;
  const quote = useSwapQuote(identity, query, JSON.stringify([query, balances.walletId]));
  // A quote past its 20 s is never sent; the button asks for a new one first.
  const shown = !sendable || quote.waiting || quote.isPlaceholderData || quote.error ? undefined : quote.data;
  const stale = shown !== undefined && (quote.expired || quote.paused);
  const current = stale || quote.isFetching ? undefined : shown;
  const acknowledgement = current
    ? acknowledgementOf(current, { pays: pay, receives: receive }, confirmedOnChain)
    : { addresses: [], missing: null };
  // Signed out or still reading the wallets, a missing wallet is not yet a reason: the button says which it is.
  const walletKnown = balances.status === 'ready' || balances.status === 'failed';
  const blocked = current
    ? balances.retry
      ? 'Your wallets could not be read'
      : blockedBy(walletKnown ? balances.walletId : '', acknowledgement.missing, current, preferences)
    : null;
  const short = balances.status === 'ready' && typed > (held?.amount ?? 0) + 1e-9;

  const [turns, setTurns] = useState(0);
  const turn = () => {
    setTurns(turns + 1);
    setPayPick(receive);
    setReceivePick(pay);
    setAmount(shown && !stale ? unitsText(shown.receives.units, shown.receives.token.decimals) : '');
  };

  // Swap asks the quote once more and sends that answer (always the latest quote).
  const [confirming, setConfirming] = useState(false);
  const send = async () => {
    if (!current) return;
    setConfirming(true);
    const fresh = await quote.latest().finally(() => setConfirming(false));
    if (!fresh || !query) return;
    const pair = `${fresh.pays.token.symbol} for ${fresh.receives.token.symbol}`;
    // What is sent is what was quoted: the same two tokens, amount in base units, slippage and speed.
    const wallet = balances.walletId;
    // A token off the list is named only when the user confirmed it; one not confirmed stops the swap.
    const acknowledged = acknowledgementOf(fresh, { pays: pay, receives: receive }, confirmedOnChain);
    const request: OperationRequest | null = wallet
      ? {
          kind: 'swap',
          pool: pool.identity,
          wallet,
          sell: sameToken(pay, baseToken) ? 'base' : 'quote',
          ...query,
          ...(acknowledged.addresses.length ? { acknowledgedUnverified: acknowledged.addresses } : {}),
        }
      : null;
    const impact = shownValue(fresh.priceImpactPercent);
    const saved = shownValue(fresh.savedUsd);
    const fees = sumOf([shownValue(fresh.fees.networkUsd), shownValue(fresh.fees.swapFeeUsd)]);
    const spec: ActionSpec = {
      title: `Swap ${pair}`,
      fields: () => [],
      rows: () => [
        { label: 'You pay', value: tokenAmountText(fresh.pays) },
        { label: 'You receive', value: tokenAmountText(fresh.receives) },
        { label: 'Least received', value: tokensText(fresh.minimum, fresh.receives.token) },
        { label: 'Price impact', value: impact === null ? 'Not measured' : `${impact}%` },
        {
          label: 'Best route',
          value: `${saved === null ? 'Saving not measured' : `Saves ${cents(saved)}`} over ${fresh.routes} routes`,
        },
        {
          label: 'Fees',
          value: fees === null ? 'Unknown' : cents(fees),
        },
        ...(fresh.unverified.length
          ? [
              {
                label: 'Unverified',
                value: fresh.unverified.map((side) => fresh[side].token.symbol).join(' and '),
              },
            ]
          : []),
      ],
      blocked: () => blockedBy(wallet, acknowledged.missing, fresh, preferences),
      commit: () => `Swap ${tokenAmountText(fresh.pays)}`,
      progress: () => `Swapping ${pair}`,
      done: () => `Swapped ${tokenAmountText(fresh.pays)} for ${fresh.receives.token.symbol}`,
      operation: () => request ?? [],
    };
    if (spec.blocked?.({})) return;
    if (preferences.confirmTransactions || fresh.reviewRequired) return onReview ? onReview(spec) : setReview(spec);
    void sendSpec(spec);
  };

  const action: TradeAction = sending
    ? { label: sending.progress, run: () => {}, disabled: true, busy: 'named' }
    : confirming
      ? { label: 'Getting the latest quote', run: () => {}, disabled: true, busy: 'quiet' }
      : closed
        ? { label: 'No liquidity', run: () => {}, disabled: true }
        : auth.status === 'signed-out'
          ? { label: 'Sign in', run: onSignIn ?? auth.signIn, disabled: false }
          : auth.status === 'loading'
            ? { label: 'Reading your session', run: () => {}, disabled: true, busy: 'quiet' }
            : !sendable
              ? { label: 'Enter an amount', run: () => {}, disabled: true }
              : short
                ? { label: `Not enough ${pay.symbol}`, run: () => {}, disabled: true }
                : blocked && balances.retry
                  ? balances.retrying
                    ? { label: 'Reading your session', run: () => {}, disabled: true, busy: 'quiet' }
                    : { label: 'Try again', run: balances.retry, disabled: false }
                  : blocked
                    ? { label: balances.walletId ? 'Over your limits' : 'Swap', run: () => {}, disabled: true }
                    : stale && !quote.isFetching
                      ? { label: 'Refresh the quote', run: quote.resume, disabled: false }
                      : !current
                        ? quote.error && !quote.isFetching
                          ? { label: 'No quote', run: () => {}, disabled: true }
                          : { label: 'Finding the best route', run: () => {}, disabled: true, busy: 'quiet' }
                        : balances.status === 'loading'
                          ? { label: 'Reading your session', run: () => {}, disabled: true, busy: 'quiet' }
                          : { label: 'Swap', run: () => void send(), disabled: false };

  const failure = quote.error;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
        {/* The form of the reference swap: each side a box with its amount and its token, the
            balance above the box at its right, and the arrow between the two that turns them round. */}
        <section aria-label="Swap amounts" className="flex flex-col gap-1">
          <AmountRow
            label="You pay"
            name={`Amount of ${pay.symbol} to pay`}
            token={pay}
            tokenSlot={
              <TokenBadge
                token={pay}
                aria-label={`You pay ${pay.symbol}. Choose another token`}
                onClick={() => setPicking('pay')}
              />
            }
            value={amount}
            onChange={setAmount}
            balance={held ? held.amount : null}
            worth={typed > 0 && payUsd !== null ? typed * payUsd : null}
            error={amountError ?? (short ? `Not enough ${pay.symbol}` : null)}
            chips={balances.status === 'ready' && (held?.amount ?? 0) > 0 ? CHIPS : []}
            onChip={(percent) => held && setAmount(amountText((held.amount * percent) / 100))}
          />
          <div className="relative flex flex-col gap-1.5">
            <FieldHead label="You receive" balance={receiveHeld ? receiveHeld.amount : null} />
            {/* The arrow that turns the two round sits between the fields, on the head of the second. */}
            <button
              type="button"
              data-inline
              aria-label={`Pay with ${receive.symbol} instead`}
              onClick={turn}
              className="-translate-x-1/2 absolute top-0 left-1/2 inline-flex size-6 items-center justify-center rounded-seg bg-raised text-fg-soft inset-ring inset-ring-line transition duration-200 ease-ui hover:text-white hover:inset-ring-line-hover"
            >
              <ArrowDownUp
                aria-hidden
                className={cn('size-3.5 transition-transform duration-500 ease-ui', turns % 2 === 1 && 'rotate-180')}
              />
            </button>
            <div className={FIELD}>
              <div className="flex items-center gap-3">
                <span className="flex h-9 min-w-0 flex-1 items-center">
                  {shown ? (
                    <span
                      key={shown.receives.units}
                      className={cn(
                        'num animate-roll-up truncate font-semibold text-title text-white transition-opacity duration-200',
                        (quote.isFetching || stale) && 'opacity-50',
                      )}
                    >
                      {unitsShort(shown.receives.units, shown.receives.token.decimals)}
                    </span>
                  ) : sendable && !failure ? (
                    <Skeleton className="h-7 w-32" />
                  ) : (
                    <span className="num font-semibold text-fg-faint text-title">—</span>
                  )}
                </span>
                <TokenBadge
                  token={receive}
                  aria-label={`You receive ${receive.symbol}. Choose another token`}
                  onClick={() => setPicking('receive')}
                />
              </div>
              <FieldFoot>
                <span className="num">{shown ? usdText(shown.receives.valueUsd) : '—'}</span>
              </FieldFoot>
            </div>
          </div>
        </section>

        {failure ? (
          <div role="alert" className="flex flex-col items-start gap-2 border-line-soft border-t pt-4">
            <span className="font-medium text-white">No quote</span>
            <span className="text-fg-soft text-meta">
              {failure instanceof ApiError
                ? (failure.reason ?? errorCase(failure).message)
                : errorCase(failure).message}
            </span>
            {errorCase(failure).step === 'retry' ? (
              <Button variant="chip" size="sm" onClick={() => void quote.refetch()}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : shown ? (
          <div className="content-enter flex flex-col gap-3">
            <section aria-label="Swap" className="trade-well overflow-hidden rounded-panel">
              <UpdatingBar active={quote.isFetching || quote.waiting} />
              <div className="flex min-h-11 items-center justify-between gap-2 px-3">
                <span className={cn('num text-fg transition-opacity duration-200', stale && 'opacity-50')}>
                  1 {receive.symbol} = {formatPrice(shown.price) ?? shown.price} {pay.symbol}
                </span>
                <Freshness
                  refreshAt={quote.refreshAt}
                  expired={quote.expired}
                  updating={quote.isFetching || quote.waiting}
                  paused={quote.paused}
                  onRefresh={quote.resume}
                />
              </div>
              <div className="flex flex-col border-line-soft border-t px-3 py-1.5">
                <Line label="Least received" hint="Below this, the swap stops">
                  {tokensText(shown.minimum, shown.receives.token)}
                </Line>
                <SlippageLine percent={shown.slippagePercent} auto={shown.slippageAuto} category={shown.category} />
                <Line label="Price impact">
                  <MeasuredValue value={shown.priceImpactPercent} format={(text) => `${text}%`} asOf={shown.asOf} />
                </Line>
                <Line
                  label={`Swap fee, ${shown.fees.swapFeePercent}%`}
                  hint={
                    shown.category === 'pegged'
                      ? 'None between native, wrapped and stable coins'
                      : `All in, and already in the price: the rate of a ${CATEGORY_WORD[shown.category]} token at your tier, taken in ${shown.fees.swapFeeSymbol}`
                  }
                >
                  <MeasuredValue value={shown.fees.swapFeeUsd} format={cents} asOf={shown.asOf} />
                </Line>
                <Line label="Network fee">
                  <MeasuredValue value={shown.fees.networkUsd} format={cents} asOf={shown.asOf} />
                </Line>
              </div>
            </section>
            <RouteCard
              route={shown.route}
              savedUsd={shownValue(shown.savedUsd)}
              scanning={quote.isFetching || quote.waiting}
            />
            {shown.unverified.length ? (
              <p role="alert" className="flex gap-2 text-caution text-meta">
                <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                {shown.unverified.map((side) => shown[side].token.symbol).join(' and ')} is not on the Invictus list:
                unverified
              </p>
            ) : null}
            {shown.warnings.length ? (
              <ul className="flex flex-col gap-1.5">
                {shown.warnings.map((warning) => (
                  <li key={warning} className="flex gap-2 text-caution text-meta">
                    <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    {warning}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : sendable && !closed ? (
          <QuoteSkeleton />
        ) : null}
      </div>

      <TradeFooter action={action} blocked={blocked} />
      {review ? <ActionDialog spec={review} open onOpenChange={(open) => !open && setReview(null)} /> : null}
      {picking ? (
        <TokenPicker
          chain={chain}
          balances={balances}
          selected={picking === 'pay' ? pay : receive}
          onPick={(token, unverified) => choose(picking, token, unverified)}
          onClose={() => setPicking(null)}
        />
      ) : null}
    </div>
  );
}
