import type { ReactNode } from 'react';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';

/** A row of the pool card: a name at the left and its figure at the right. */
export function StatRow({ label, hint, children }: { label: ReactNode; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-4 py-1.5">
      {hint ? (
        <Tooltip content={hint}>
          <span className="cursor-help truncate text-fg-soft decoration-fg-faint decoration-dotted underline-offset-4 hover:underline">
            {label}
          </span>
        </Tooltip>
      ) : (
        <span className="truncate text-fg-soft">{label}</span>
      )}
      <span className="flex min-w-0 shrink-0 items-center gap-2">{children}</span>
    </div>
  );
}

/**
 * A figure of a row, as plain mono text in white (the figures of the pool card are numbers alone,
 * with no pill, badge or chip around them).
 */
export function StatValue({ children }: { children: ReactNode }) {
  return <span className="num truncate text-right text-white">{children}</span>;
}

/** A group of rows inside the card, under its title; `quiet` leaves the title to a screen reader. */
export function StatGroup({ title, quiet, children }: { title: string; quiet?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn('flex flex-col', quiet && 'mt-2 border-line-soft border-t')}>
      <h3 className={quiet ? 'sr-only' : 'px-4 pt-4 pb-1 font-medium text-fg-dim text-meta'}>{title}</h3>
      <div className="flex flex-col divide-y divide-line-soft">{children}</div>
    </section>
  );
}

/**
 * Two shares of one whole as a thin bar, the first from the left: the tokens of the liquidity, or the buys and the
 * sells. Drawn in SVG, so a share is an attribute and not an inline style. `first` is a part of 1.
 */
export function SplitBar({
  first,
  label,
  tones = ['fill-white', 'fill-fg-faint'],
}: {
  first: number;
  label: string;
  tones?: readonly [string, string];
}) {
  const share = Math.min(1, Math.max(0, first)) * 100;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 100 4"
      preserveAspectRatio="none"
      className="h-1.5 w-full overflow-hidden rounded-full"
    >
      {/* The second part is the whole line under the first, so only the first moves when the share changes. */}
      <rect x="0" y="0" width="100" height="4" className={tones[1]} />
      <rect x="0" y="0" width={share} height="4" className={cn(tones[0], 'grow-rect')} />
    </svg>
  );
}
