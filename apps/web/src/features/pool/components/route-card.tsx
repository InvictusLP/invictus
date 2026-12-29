'use client';

import type { SwapRoute, TokenCategory, ZapQuote } from '@invictus/schemas';
import { Check, Info, Sparkles } from 'lucide-react';
import { Logo } from '@/components/identity/logo';
import { swapSourceOf } from '@/components/identity/registry';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { formatUsdCents } from '@/lib/format';

/** What the card says of the fee: a swap's all-in rate by category, or a zap's platform fee. */
export type RouteFee =
  | { kind: 'swap'; percent: string; category: TokenCategory }
  | { kind: 'zap'; platformPercent: ZapQuote['fees']['platformFeePercent'] };

const percentText = (value: number | string) => `${Number(Number(value).toPrecision(6))}%`;
const cents = (value: string) => formatUsdCents(value) ?? `$${value}`;

/**
 * The route card (minimal, no path, only that Invictus gave the user the best): what it saved, how
 * many sources it checked and which gives the most, and the fee in a few words, with how it works in a tooltip (no fee
 * dialog). While a new quote is asked it says so and its edge runs faster.
 */
export function RouteCard({
  route,
  savedUsd,
  note,
  scanning,
  fee,
}: {
  route: SwapRoute | null;
  savedUsd: string | null;
  note: string;
  scanning: boolean;
  fee: RouteFee | null;
}) {
  const saved = savedUsd !== null && Number(savedUsd) > 0;
  const source = route ? swapSourceOf(route.source) : null;
  const feeText =
    fee === null ? null : fee.kind === 'zap' ? (
      typeof fee.platformPercent === 'string' ? (
        `Platform fee: ${fee.platformPercent}%`
      ) : (
        'Platform fee unavailable'
      )
    ) : Number(fee.percent) === 0 ? (
      'No swap fee'
    ) : (
      <span>
        <span className="num text-fg-soft">{percentText(fee.percent)}</span> fee, already in the price
      </span>
    );

  return (
    <section
      aria-label="Best route"
      aria-busy={scanning}
      data-scanning={scanning || undefined}
      className="ai-card flex flex-col gap-3 p-3.5"
    >
      <div className="flex items-start gap-3">
        <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-hi" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            key={scanning ? 'scanning' : `found-${savedUsd}`}
            data-scanning={scanning || undefined}
            className="ai-sweep font-medium"
          >
            {scanning ? 'Finding the best route' : 'Invictus picked the best route'}
          </span>
          <span className="text-fg-dim text-meta">{note}</span>
        </span>
        {saved && !scanning ? (
          <span className="flex shrink-0 flex-col items-end">
            <span key={savedUsd} className="num animate-roll-up font-semibold text-pair text-white">
              {cents(savedUsd)}
            </span>
            <span className="text-fg-dim text-meta">saved</span>
          </span>
        ) : scanning ? (
          <Skeleton className="h-5 w-14" />
        ) : null}
      </div>

      {route && source ? (
        <p
          className={cn(
            'flex items-center gap-1.5 text-fg-soft text-meta transition-opacity',
            scanning && 'opacity-60',
          )}
        >
          <Check aria-hidden className="size-3.5 shrink-0 text-pos" />
          <span>Checked {route.compared.length} sources,</span>
          <Logo name={source.name} src={source.logo} shape="square" size={14} />
          <span className="text-white">{source.name}</span>
          <span>gives you the most</span>
        </p>
      ) : null}

      {fee && feeText ? (
        <Tooltip side="bottom" content={feeNote(fee)}>
          <button
            type="button"
            className="-mt-1 flex items-center gap-1 self-start text-fg-dim text-meta transition-colors duration-200 ease-ui hover:text-white"
          >
            {feeText}
            <Info aria-hidden className="size-3.5" />
          </button>
        </Tooltip>
      ) : null}
    </section>
  );
}

/** How the fee works, in a sentence or two: all-in, in the quote, a source's own fee taken from it, not added. */
const feeNote = (fee: RouteFee) =>
  fee.kind === 'zap'
    ? typeof fee.platformPercent === 'string'
      ? 'The platform fee applies when you open the position.'
      : fee.platformPercent.reason
    : 'Invictus compares every source and takes the route that gives you the most after fees. The fee is all-in: a source’s own fee comes out of it, never on top.';
