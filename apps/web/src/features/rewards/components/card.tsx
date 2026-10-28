import type { ReactNode } from 'react';
import { LogoMark } from '@/components/identity/logo-mark';
import { PANEL } from '@/components/ui/panel';
import { Tag } from '@/components/ui/tag';
import { cn } from '@/lib/cn';

// The parts of the Rewards pages (owner, 2026-10-15): every card is drawn as the Activity card of Profile, the one the
// owner kept — `--panel`, a hairline, a plain title, and rows of a name and a figure in a pill. Colour is used where it
// means something (owner, the same day: premium, not plain): the brand red for the brand's own mark, for what is the
// user's own and for the way up; no green (owner, the same day). No icon in a head, no dots.

type CardProps = {
  title: string;
  /** A control or a figure at the right of the head. */
  aside?: ReactNode;
  className?: string | undefined;
  children: ReactNode;
};

/**
 * A card: `--panel` with a faint light from its top edge, as the cards of the landing site have it, radius 12px, a
 * hairline, and a head with its title in white.
 */
export function Card({ title, aside, className, children }: CardProps) {
  return (
    <section aria-label={title} className={cn('flex min-w-0 flex-col overflow-hidden', PANEL, className)}>
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 px-5">
        <h2 className="truncate font-medium text-white">{title}</h2>
        {aside}
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

// The title of a group of cards is shared with the other pages' panels, such as the settings.
export { SectionTitle } from '@/components/ui/panel';

/** A row of a card: a name at the left, and its figure or control at the right. */
export function Row({ label, children, under }: { label: ReactNode; children: ReactNode; under?: ReactNode }) {
  return (
    <div className="flex min-h-13 items-center justify-between gap-4 px-5 py-2 transition-colors hover:bg-fill-1">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-fg">{label}</span>
        {under ? <span className="truncate text-fg-dim text-meta">{under}</span> : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">{children}</span>
    </div>
  );
}

/** The mark of points: the brand's own mark, in the brand red unless a quieter colour is asked for. */
export function PointsMark({ className }: { className?: string | undefined }) {
  return <LogoMark className={cn('size-3.5 fill-current text-accent', className)} />;
}

/** "You", on what is the user's own: a tint of the brand red. */
export function YouTag() {
  return <Tag tone="own">You</Tag>;
}

/** The user's own row of a table: a tint of the brand red and the red line at its left edge. */
export const OWN_ROW = 'bg-accent/6 shadow-[inset_2px_0_0_var(--color-accent)]';

/** A column head of a table: plain words in the quiet text colour, no capitals. */
export function ColumnHead({ children, right = false }: { children: ReactNode; right?: boolean }) {
  return (
    <th scope="col" className={cn('h-11 px-4 font-normal text-fg-dim text-meta', right ? 'text-right' : 'text-left')}>
      {children}
    </th>
  );
}
