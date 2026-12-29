'use client';

import { BIN_WARNING, type TokenCategory, type ZapQuote } from '@invictus/schemas';
import { ChevronDown, RefreshCw, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { ApiError, errorCase } from '@/api';
import { MeasuredValue } from '@/components/states/measured-value';
import { Button } from '@/components/ui/button';
import { PanelLabel } from '@/components/ui/panel';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { formatUsdCents } from '@/lib/format';
import { shownNumber, shownText, shownValue } from '@/lib/measured';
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

/**
 * The slippage a quote was made at, in words: the user's own, or the default of the token's category,
 * which may be raised by how far the token stepped in the last minute.
 */
export const slippageWords = (percent: string, auto: boolean, category: TokenCategory) =>
  auto ? `${percent}% slippage, the default for a ${CATEGORY_WORD[category]} token` : `${percent}% slippage, your own`;

/** A row of figures: a name, with a hint on hover when it needs one, and its value at the right. */
/**
 * How many bins the deposit spans, under what it receives: plain while one position holds them,
 * amber past `BIN_WARNING.caution` and red past `BIN_WARNING.danger`, as a deposit over many bins is sent in several
 * transactions, any of which may fail. The warning says so on hover and what to do about it.
 */
function BinCount({ bins }: { bins: number }) {
  const level = bins > BIN_WARNING.danger ? 'danger' : bins > BIN_WARNING.caution ? 'caution' : null;
  const value = <span className="num">{bins}</span>;
  return (
    <Line label="Bins">
      {level ? (
        <Tooltip
          content={`${bins} bins is ${level === 'danger' ? 'far ' : ''}more than one position holds, so the deposit goes out in several transactions. It may not finish, and need to be tried again. Consider moving or narrowing the price range to use fewer bins.`}
        >
          <span
            className={cn(
              'inline-flex cursor-help items-center gap-1.5',
              level === 'danger' ? 'text-neg' : 'text-caution',
            )}
          >
            <TriangleAlert aria-hidden className="size-3.5" />
            {value}
          </span>
        </Tooltip>
      ) : (
        value
      )}
    </Line>
  );
}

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
        Updating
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

/**
 * A summary that opens to its details in place (the figures of a quote in two levels, what most
 * users read first and the rest one press away). The chevron turns as it opens.
 */
export function Disclosure({
  summary,
  aside,
  label,
  children,
}: {
  summary: ReactNode;
  /** What sits at the right of the summary and is pressed on its own, such as the quote's refresh. */
  aside?: ReactNode;
  /** What the button does, for a screen reader: "the details of the swap". */
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col">
      <div className="flex min-h-11 items-center gap-2 pr-2 transition-colors duration-200 ease-ui hover:bg-fill-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? 'Hide' : 'Show'} ${label}`}
          onClick={() => setOpen(!open)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 pl-3 text-left"
        >
          <span className="flex min-w-0 flex-1 items-center justify-between gap-3">{summary}</span>
          {aside ? null : (
            <ChevronDown
              aria-hidden
              className={cn(
                'size-4 shrink-0 text-fg-dim transition-transform duration-300 ease-ui',
                open && 'rotate-180',
              )}
            />
          )}
        </button>
        {aside}
        {aside ? (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            onClick={() => setOpen(!open)}
            className="flex size-7 items-center justify-center text-fg-dim"
          >
            <ChevronDown className={cn('size-4 transition-transform duration-300 ease-ui', open && 'rotate-180')} />
          </button>
        ) : null}
      </div>
      <div id={id} data-open={open || undefined} className="reveal">
        <div>
          <div className="flex flex-col border-line-soft border-t px-3 py-1.5">{children}</div>
        </div>
      </div>
    </div>
  );
}

/** Where a quote will show while the first one is asked: the shape of the summary, and the route card searching. */
export function QuoteSkeleton({ note }: { note: string }) {
  return (
    <div aria-busy="true" className="skeleton-surface flex flex-col gap-3">
      <span role="status" className="sr-only">
        Finding the best route
      </span>
      <div className="trade-well flex flex-col overflow-hidden rounded-panel">
        <UpdatingBar active />
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-7 w-36" />
          <Skeleton className="h-4 w-full" />
        </div>
      </div>
      <RouteCard route={null} savedUsd={null} note={note} scanning fee={null} />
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
 * What a deposit would do, read from the quote: the total, what reaches the position
 * and the least it may receive; when a swap balances it, that Invictus took the best of the routes it compared and
 * what that saved, with the route and the sources it was compared with; and what opening the position costs, nothing
 * for its close and no estimate of earnings. The cost to open is the sum of the three figures shown under it, for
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
        <span className="font-medium text-white">The quote could not be made</span>
        <span className="text-fg-soft text-meta">{reason ?? found.message}</span>
        {found.step === 'retry' ? (
          <Button variant="chip" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    );
  }
  if (pending || !quote) return <QuoteSkeleton note="Asking every route for this deposit" />;

  const { fees, swap } = quote;
  const { transactions, platformFeePercent, takenBy } = fees;
  const poolFee = swap?.route.compared.find((entry) => entry.source === 'pool')?.feePercent;
  const total = sumOf(quote.pays.map((paid) => shownValue(paid.valueUsd)));
  const opening = sumOf([shownValue(fees.networkUsd), shownValue(fees.platformOpenUsd)]);
  const discounted = (shownNumber(fees.platformDiscountUsd) ?? 0) > 0;
  const impact = swap ? shownNumber(swap.priceImpactPercent) : null;
  return (
    <div className="content-enter flex flex-col gap-3">
      <section aria-label="Deposit" className="trade-well flex flex-col overflow-hidden rounded-panel">
        <UpdatingBar active={updating} />
        <div className="flex flex-col gap-0.5 px-3 pt-3 pb-2">
          <div className="flex items-center justify-between gap-3">
            <PanelLabel>Total deposit</PanelLabel>
            <Freshness
              refreshAt={refreshAt}
              expired={expired}
              updating={updating}
              paused={paused}
              onRefresh={onRefresh}
            />
          </div>
          <span
            key={total ?? 'unpriced'}
            className={cn(
              'num animate-roll-up font-semibold text-title text-white transition-opacity duration-200',
              (updating || paused || expired) && 'opacity-50',
            )}
          >
            {total === null ? '—' : cents(total)}
          </span>
        </div>
        <div className="flex flex-col border-line-soft border-t px-3 py-1.5">
          <Line label="Into the position">
            {tokenAmountText(quote.deposit.base)} + {tokenAmountText(quote.deposit.quote)}
          </Line>
          <Line
            label="Least received"
            hint={`Below this, at ${slippageWords(quote.slippagePercent, quote.slippageAuto, quote.category)}, the deposit stops`}
          >
            {tokensText(quote.minimum.base, quote.deposit.base.token)} +{' '}
            {tokensText(quote.minimum.quote, quote.deposit.quote.token)}
          </Line>
          {quote.bins !== null ? <BinCount bins={quote.bins} /> : null}
        </div>
      </section>

      {swap ? (
        <RouteCard
          route={swap.route}
          savedUsd={shownValue(swap.savedUsd)}
          scanning={updating}
          fee={{ kind: 'zap', platformPercent: fees.platformFeePercent }}
          note={`Balances ${tokenAmountText(swap.from)}${
            impact === null
              ? ', its price impact not measured'
              : impact >= 0.01
                ? `, moving the price ${impact.toFixed(2)}%`
                : ''
          }`}
        />
      ) : null}

      <section aria-label="Costs" className="trade-well overflow-hidden rounded-panel">
        <Disclosure
          label="the costs to open"
          summary={
            <>
              <span className="text-fg-soft">Cost to open</span>
              <span className="num font-medium text-white">{opening === null ? 'Unavailable' : cents(opening)}</span>
            </>
          }
        >
          <Line
            label={
              typeof transactions === 'number'
                ? `Network, ${transactions} ${transactions === 1 ? 'transaction' : 'transactions'}`
                : 'Network, transaction count unavailable'
            }
            hint={typeof transactions === 'number' ? 'Paid to the chain' : transactions.reason}
          >
            <MeasuredValue value={fees.networkUsd} format={cents} asOf={quote.asOf} />
          </Line>
          {swap?.route.source === 'pool' && poolFee !== undefined ? (
            <Line label="Pool swap fee" hint="Included in the quoted output">
              {poolFee}%
            </Line>
          ) : null}
          <Line
            label={
              typeof platformFeePercent === 'string'
                ? `Platform fee, ${platformFeePercent}%`
                : 'Platform fee unavailable'
            }
            hint={
              typeof platformFeePercent !== 'string'
                ? platformFeePercent.reason
                : typeof takenBy !== 'string'
                  ? takenBy.reason
                  : takenBy === 'swap'
                    ? 'Taken from the swap'
                    : 'Paid separately'
            }
          >
            {discounted ? (
              <span className="flex items-baseline gap-1.5">
                <s className="text-fg-dim text-meta">{usdText(fees.platformFeeUsd)}</s>
                {usdText(fees.platformOpenUsd)}
              </span>
            ) : (
              <MeasuredValue value={fees.platformOpenUsd} format={cents} asOf={quote.asOf} />
            )}
          </Line>
          {typeof takenBy !== 'string' ? (
            <Line label="Fee collection" hint={takenBy.reason}>
              Unavailable
            </Line>
          ) : null}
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
        </Disclosure>
      </section>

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
