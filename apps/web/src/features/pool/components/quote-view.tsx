'use client';

import { compareRatios, divideRatios, multiplyRatios, parseRatio } from '@invictus/core';
import { BIN_WARNING, type TokenCategory, type ZapQuote } from '@invictus/schemas';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { ApiError, errorCase } from '@/api';
import { MeasuredValue } from '@/components/states/measured-value';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { formatFee, formatUsdCents } from '@/lib/format';
import { exactValue, isExact, shownNumber, shownText, shownValue } from '@/lib/measured';
import { tokenAmountText, tokensText } from '@/lib/units';
import { QUIET_MS } from '../hooks/use-quote';
import { sumOf } from '../model/prices';
import { RouteCard } from './route-card';

/** A small amount of dollars to the cent, and under a cent as such, never as `$0.00` that reads as nothing. */
export const cents = (value: string) => {
  const amount = Number(value);
  if (amount > 0 && amount < 0.01) return '<$0.01';
  return formatUsdCents(value) ?? '—';
};
/** A measured dollar figure to the cent, or a dash when there is none to show. */
const usdText = (value: Parameters<typeof shownText<string>>[0]) => shownText(value, cents) ?? '—';
export const CATEGORY_WORD: Record<TokenCategory, string> = {
  pegged: 'pegged',
  high: 'high-cap',
  mid: 'mid-cap',
  low: 'low-cap',
  micro: 'micro-cap',
  fresh: 'fresh',
};

/** The slippage a quote was made at: the user's own, or marked as the default of the token's category. */
export function SlippageLine({ percent, auto, category }: { percent: string; auto: boolean; category: TokenCategory }) {
  return (
    <Line label="Slippage" {...(auto ? { hint: `The default for a ${CATEGORY_WORD[category]} token` } : {})}>
      {percent}%{auto ? <span className="font-sans text-fg-dim"> auto</span> : null}
    </Line>
  );
}

/**
 * How many bins the deposit spans: plain while one position holds them, amber past `BIN_WARNING.caution` and red past
 * `BIN_WARNING.danger`, as a deposit over many bins is sent in several transactions, any of which may fail.
 */
function BinCount({ bins }: { bins: number }) {
  const tone = bins > BIN_WARNING.danger ? 'text-neg' : bins > BIN_WARNING.caution ? 'text-caution' : null;
  return (
    <>
      <Line label="Bins">
        <span className={cn('inline-flex items-center gap-1.5', tone)}>
          {tone ? <TriangleAlert aria-hidden className="size-3.5" /> : null}
          {bins}
        </span>
      </Line>
      {tone ? (
        <p className={cn('pb-1.5 text-meta', tone)}>
          Sent in several transactions, and may not finish. A narrower range uses fewer bins.
        </p>
      ) : null}
    </>
  );
}

/** A row of figures: a name, with a hint on hover when it needs one, and its value at the right. */
export function Line({
  label,
  hint,
  children,
  strong,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  strong?: boolean;
}) {
  return (
    <div className="flex min-h-8 items-baseline justify-between gap-3 py-1.5">
      {hint ? (
        <Tooltip content={hint}>
          <span className="shrink-0 cursor-help text-fg-soft decoration-fg-faint decoration-dotted underline-offset-4 hover:underline">
            {label}
          </span>
        </Tooltip>
      ) : (
        <span className="shrink-0 text-fg-soft">{label}</span>
      )}
      <span className={cn('num text-right', strong ? 'font-semibold text-white' : 'text-fg')}>{children}</span>
    </div>
  );
}

const PLATFORM_MIN_USD = '0.10';

function minimumApplies({ fees, pays }: ZapQuote, total: string | null) {
  const gross = exactValue(fees.platformFeeUsd);
  if (gross === null || total === null || !pays.every((paid) => isExact(paid.valueUsd))) return false;
  const minimum = parseRatio(PLATFORM_MIN_USD);
  if (compareRatios(parseRatio(gross), minimum) !== 0) return false;
  const rate = divideRatios(parseRatio(fees.platformFeePercent), parseRatio('100'));
  return compareRatios(multiplyRatios(parseRatio(total), rate), minimum) < 0;
}

/** The two tokens of a deposit, a line each. One too long for its row wraps, and is never cut. */
function Amounts({ of }: { of: readonly string[] }) {
  return of.map((text) => (
    <span key={text} className="wrap-anywhere block">
      {text}
    </span>
  ));
}

/**
 * When the quote on screen is asked again, as a small pill beside it (the timer and the
 * refresh are one clock): a ring that empties over the 15 seconds to the next ask and the seconds left, the same
 * `refreshAt` the panel asks at, so it reaches zero as the new quote is asked. While it is asked the pill says so.
 * Once the quote expired, or refreshing paused because the user was away, the pill becomes the button that asks for a
 * new one.
 */
export function Freshness({
  refreshAt,
  expired,
  updating,
  paused,
  onRefresh,
}: {
  /** When the next ask is, in ms on the browser's clock; null while nothing is scheduled. */
  refreshAt: number | null;
  expired: boolean;
  updating: boolean;
  paused: boolean;
  onRefresh: () => void;
}) {
  // Ticks only to draw again; the time itself is read as it draws, so the count never runs behind the schedule.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 250);
    return () => window.clearInterval(timer);
  }, []);
  const pill = 'num flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill px-2 text-meta';
  if (updating)
    return (
      <span role="status" className={cn(pill, 'bg-fill-2 text-fg-soft')}>
        <RefreshCw aria-hidden className="size-3 animate-spin" />
        <span className="sr-only">Updating</span>
      </span>
    );
  if (paused || expired || refreshAt === null)
    return (
      <button
        type="button"
        onClick={onRefresh}
        aria-label={paused ? 'The quote is paused. Refresh it' : 'The quote expired. Refresh it'}
        className={cn(
          pill,
          'bg-accent/12 text-accent-hi inset-ring inset-ring-accent/40 transition-colors duration-200 ease-ui hover:bg-accent/20',
        )}
      >
        <RefreshCw aria-hidden className="size-3 animate-spin-slow" />
        Refresh
      </button>
    );
  const left = Math.min(QUIET_MS, Math.max(0, refreshAt - Date.now()));
  const seconds = Math.ceil(left / 1000);
  const share = Math.min(1, left / QUIET_MS);
  const length = 2 * Math.PI * 5;
  return (
    <span className={cn(pill, 'bg-fill-2 text-fg-soft')}>
      <svg aria-hidden viewBox="0 0 14 14" className="size-3.5 -rotate-90">
        <circle cx="7" cy="7" r="5" fill="none" strokeWidth="2.5" className="stroke-fill-4" />
        <circle
          cx="7"
          cy="7"
          r="5"
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - share)}
          className="stroke-white transition-all duration-300 ease-linear"
        />
      </svg>
      <span>
        {seconds}s<span className="sr-only"> to the next quote</span>
      </span>
    </span>
  );
}

/** The thin line along the top of a quote: still while it holds, a running red light while it is asked again. */
export function UpdatingBar({ active }: { active: boolean }) {
  return <div aria-hidden className={cn('h-px shrink-0', active ? 'bar-run bg-fill-2' : 'bg-transparent')} />;
}

/** Where a quote will show while the first one is asked: the shape of the summary, and the route card searching. */
export function QuoteSkeleton() {
  return (
    <div aria-busy="true" className="skeleton-surface flex flex-col gap-3">
      <span role="status" className="sr-only">
        Finding the best route
      </span>
      <div className="trade-well flex flex-col overflow-hidden rounded-panel">
        <UpdatingBar active />
        <div className="flex flex-col gap-4 p-3">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      </div>
      <RouteCard route={null} savedUsd={null} scanning />
    </div>
  );
}

type QuoteViewProps = {
  quote: ZapQuote | undefined;
  pending: boolean;
  updating: boolean;
  paused: boolean;
  expired: boolean;
  refreshAt: number | null;
  error: unknown;
  /** A problem the panel found before asking, which a quote cannot answer. */
  problem: string | null;
  onRetry: () => void;
  /** Asks for a new quote once this one expired or paused. */
  onRefresh: () => void;
};

/**
 * What a deposit would do, read from the quote, with nothing to open: the total, what reaches the position, the least
 * it may receive, the slippage and price impact, and what opening it costs, nothing for its close and no estimate of
 * earnings; when a swap balances it, the best of the routes Invictus compared and what that saved. The cost to open is the sum of the three figures shown under it, for
 * display only.
 */
export function QuoteView({
  quote,
  pending,
  updating,
  paused,
  expired,
  refreshAt,
  error,
  problem,
  onRetry,
  onRefresh,
}: QuoteViewProps) {
  if (problem) return null;
  if (error && !quote) {
    const reason = error instanceof ApiError ? error.reason : undefined;
    const found = errorCase(error);
    return (
      <div role="alert" className="flex flex-col items-start gap-2 border-line-soft border-t pt-4">
        <span className="font-medium text-white">No quote</span>
        <span className="text-fg-soft text-meta">{reason ?? found.message}</span>
        {found.step === 'retry' ? (
          <Button variant="chip" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    );
  }
  if (pending || !quote) return <QuoteSkeleton />;

  const { fees, swap } = quote;
  const total = sumOf(quote.pays.map((paid) => shownValue(paid.valueUsd)));
  const opening = sumOf([shownValue(fees.networkUsd), shownValue(fees.platformOpenUsd)]);
  const percent = formatFee(fees.platformFeePercent) ?? `${fees.platformFeePercent}%`;
  const discounted = (shownNumber(fees.platformDiscountUsd) ?? 0) > 0;
  return (
    <div className="content-enter flex flex-col gap-3">
      <section aria-label="Deposit" className="trade-well flex flex-col overflow-hidden rounded-panel">
        <UpdatingBar active={updating} />
        <div className="flex min-h-11 items-center justify-between gap-3 px-3">
          <span className="flex min-w-0 items-baseline gap-2">
            <span
              key={total ?? 'unpriced'}
              className={cn(
                'num animate-roll-up font-semibold text-pair text-white transition-opacity duration-200',
                (updating || paused || expired) && 'opacity-50',
              )}
            >
              {total === null ? '—' : cents(total)}
            </span>
            <span className="text-fg-dim text-meta">total</span>
          </span>
          <Freshness
            refreshAt={refreshAt}
            expired={expired}
            updating={updating}
            paused={paused}
            onRefresh={onRefresh}
          />
        </div>
        <div className="flex flex-col border-line-soft border-t px-3 py-1.5">
          <Line label="Into the position">
            <Amounts of={[tokenAmountText(quote.deposit.base), tokenAmountText(quote.deposit.quote)]} />
          </Line>
          <Line label="Least received" hint="Below this, the deposit stops">
            <Amounts
              of={[
                tokensText(quote.minimum.base, quote.deposit.base.token),
                tokensText(quote.minimum.quote, quote.deposit.quote.token),
              ]}
            />
          </Line>
          <SlippageLine percent={quote.slippagePercent} auto={quote.slippageAuto} category={quote.category} />
          {swap ? (
            <>
              <Line label="Balancing swap">
                <Amounts of={[tokenAmountText(swap.from)]} />
              </Line>
              <Line label="Price impact">
                <MeasuredValue value={swap.priceImpactPercent} format={(text) => `${text}%`} asOf={quote.asOf} />
              </Line>
            </>
          ) : null}
          {quote.bins !== null ? <BinCount bins={quote.bins} /> : null}
        </div>
        <div className="flex flex-col border-line-soft border-t px-3 py-1.5">
          <div className="flex min-h-8 items-baseline justify-between gap-3 py-1.5">
            <span className="text-fg">Cost to open</span>
            <span className="num font-medium text-white">{opening === null ? '—' : cents(opening)}</span>
          </div>
          <Line label={`Network fee, ${fees.transactions} ${fees.transactions === 1 ? 'transaction' : 'transactions'}`}>
            <MeasuredValue value={fees.networkUsd} format={cents} asOf={quote.asOf} />
          </Line>
          {swap ? <Line label="Swap fee">None</Line> : null}
          <Line
            label={minimumApplies(quote, total) ? 'Platform fee (min)' : `Platform fee, ${percent}`}
            hint={`${percent} of the position's value when it opens, at least ${cents(PLATFORM_MIN_USD)}. ${fees.takenBy === 'swap' ? 'Taken from the swap' : 'Paid by a fee step of its own'}`}
          >
            {discounted ? (
              <span className="flex items-baseline gap-1.5">
                <s className="text-fg-dim text-meta">{usdText(fees.platformFeeUsd)}</s>
                {usdText(fees.platformOpenUsd)}
              </span>
            ) : (
              usdText(fees.platformOpenUsd)
            )}
          </Line>
          {discounted ? (
            <Line
              label="Referral discount, 10%"
              hint={
                fees.discountEndsAt
                  ? `For 90 days from the code you used, until ${new Date(fees.discountEndsAt * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
                  : 'For 90 days from the code you used'
              }
            >
              <span className="text-pos">−{usdText(fees.platformDiscountUsd)}</span>
            </Line>
          ) : null}
        </div>
      </section>

      {swap ? <RouteCard route={swap.route} savedUsd={shownValue(swap.savedUsd)} scanning={updating} /> : null}

      {quote.warnings.length ? (
        <ul className="flex flex-col gap-1.5">
          {quote.warnings.map((warning) => (
            <li key={warning} className="flex gap-2 text-caution text-meta">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {warning}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
