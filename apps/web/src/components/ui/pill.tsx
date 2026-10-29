import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

// A figure in a pill (owner, 2026-10-15: the rows of Rewards, then of every page). Colour is used where it means
// something: the brand red for what is the user's own, and no green.
type Tone = 'neutral' | 'quiet' | 'accent';

const TONE: Record<Tone, string> = {
  neutral: 'bg-fill-1 text-white inset-ring-edge',
  quiet: 'text-fg-soft inset-ring-edge',
  // What is the user's own: the brand red's light tone on a tint of the red.
  accent: 'bg-accent/12 text-white inset-ring-accent/40',
};

type PillProps = {
  children: ReactNode;
  size?: 'sm' | 'lg';
  tone?: Tone;
  /** Words, such as a kind, in the interface face instead of the mono face of figures. */
  words?: boolean;
  /** The figure a card adds up to, such as the total of a claim. */
  strong?: boolean;
  className?: string | undefined;
};

/** A figure in a rounded pill with a hairline, in the tone of what it is. */
export function Pill({ children, size = 'sm', tone = 'neutral', words = false, strong = false, className }: PillProps) {
  return (
    <span
      className={cn(
        'num inline-flex items-center gap-1.5 whitespace-nowrap rounded-full inset-ring',
        size === 'lg' ? 'h-11 gap-2 px-5 font-medium text-title' : 'h-7 px-3',
        TONE[tone],
        words && 'font-sans',
        strong && 'font-semibold',
        className,
      )}
    >
      {children}
    </span>
  );
}
