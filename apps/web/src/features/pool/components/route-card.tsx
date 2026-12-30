'use client';

import type { SwapRoute } from '@invictus/schemas';
import { Logo } from '@/components/identity/logo';
import { swapSourceOf } from '@/components/identity/registry';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { formatUsdCents } from '@/lib/format';

const cents = (value: string) => formatUsdCents(value) ?? `$${value}`;

/**
 * The route card: the best of the sources Invictus compared, and what it saved. Its fee and its price impact are rows of
 * the quote. While a new quote is asked its edge runs faster.
 */
export function RouteCard({
  route,
  savedUsd,
  scanning,
}: {
  route: SwapRoute | null;
  savedUsd: string | null;
  scanning: boolean;
}) {
  const saved = savedUsd !== null && Number(savedUsd) > 0;
  const source = route ? swapSourceOf(route.source) : null;
  return (
    <section
      aria-label="Best route"
      aria-busy={scanning}
      data-scanning={scanning || undefined}
      className="ai-card flex min-h-11 items-center gap-2 px-3 py-2"
    >
      {route && source ? (
        <span className={cn('flex min-w-0 flex-1 items-center gap-1.5 transition-opacity', scanning && 'opacity-60')}>
          <Logo name={source.name} src={source.logo} shape="square" size={14} />
          <span className="truncate font-medium text-white">{source.name}</span>
          <span className="shrink-0 text-fg-dim text-meta">
            {route.compared.length > 1 ? `best of ${route.compared.length}` : null}
          </span>
        </span>
      ) : (
        <Skeleton className="h-4 w-28" />
      )}
      {saved ? (
        <span className={cn('shrink-0 text-fg-dim text-meta transition-opacity', scanning && 'opacity-60')}>
          saves{' '}
          <span key={savedUsd} className="num font-semibold text-white">
            {cents(savedUsd)}
          </span>
        </span>
      ) : null}
    </section>
  );
}
