import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * A panel: a `panel` rectangle with a 12px radius and a hairline outline (DESIGN.md 7, Panels), with a faint light
 * from its top edge as the cards of the landing site have it. Every floating card of the terminal is one of these
 * (owner, 2026-10-15: the cards of Rewards, then of every page).
 */
export const PANEL =
  'rounded-panel bg-panel bg-linear-to-b from-white/[0.035] to-transparent to-40% inset-ring inset-ring-line';

/**
 * A panel that floats over the page from a control: a popover or a menu. The same light and hairline as a card, on a
 * fill the page shows through, blurred (owner, 2026-10-15: every floating panel in the look of the cards).
 */
export const FLOATING =
  'rounded-panel bg-surface/95 bg-linear-to-b from-white/[0.035] to-transparent to-40% inset-ring inset-ring-edge backdrop-blur-xl';

/** The title of a group of cards, with a short line of the brand red before it (the Rewards pages, owner 2026-10-15). */
export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-2.5 font-semibold text-pair text-white">
      <span aria-hidden className="h-4 w-0.75 rounded-full bg-accent" />
      {children}
    </h2>
  );
}

export function Panel({ className, ...props }: ComponentProps<'section'>) {
  return <section className={cn('flex min-w-0 flex-col', PANEL, className)} {...props} />;
}

export function PanelHeader({ className, ...props }: ComponentProps<'header'>) {
  return (
    <header
      className={cn('flex h-10.5 shrink-0 items-center justify-between gap-3 border-line border-b px-3', className)}
      {...props}
    />
  );
}

export function PanelTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('font-semibold text-num text-white', className)} {...props} />;
}

export function PanelBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex min-w-0 flex-col gap-3 p-3', className)} {...props} />;
}

/**
 * The label above a value or a field: plain words in the quiet colour, no capitals, as the settings and the menus
 * have them (owner, 2026-10-15: every modal in the look of the settings).
 */
export function PanelLabel({ className, ...props }: ComponentProps<'span'>) {
  return <span className={cn('text-fg-dim text-meta', className)} {...props} />;
}
