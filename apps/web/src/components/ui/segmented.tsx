'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import { ToggleGroup } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

// A dark well with square-ish segments; the chosen one is lit faintly white with white text (owner, 2026-10-23: the
// Buy/Sell selector of the trade panel, for every selector of the app; only Buy and Sell are lit green and red).
const trackVariants = cva('inline-flex items-center gap-1 rounded-frame bg-well p-1 inset-ring inset-ring-line', {
  variants: { stretch: { true: 'flex w-full', false: '' } },
  defaultVariants: { stretch: false },
});

const itemVariants = cva(
  'inline-flex flex-1 items-center justify-center rounded-seg px-3 font-medium text-fg-dim transition-colors duration-200 ease-ui hover:text-fg data-[state=on]:font-semibold data-[state=on]:text-white',
  {
    variants: {
      tone: {
        // A small choice beside a figure (a timeframe, a coin, a setting): mono, in the size of the figures.
        track: 'num h-6.5 text-meta',
        // A mode switch heading a panel (pay as, order side): the size of a control.
        mode: 'h-8 text-body',
      },
    },
    defaultVariants: { tone: 'track' },
  },
);

/**
 * The light of the chosen segment (owner, 2026-10-23): white, or green and red for the two sides of an order.
 */
export const TINT = {
  pos: 'data-[state=on]:bg-pos/10',
  neg: 'data-[state=on]:bg-neg/10',
  neutral: 'data-[state=on]:bg-white/10',
} as const;

type SegmentedProps<T extends string> = VariantProps<typeof itemVariants> &
  VariantProps<typeof trackVariants> & {
    value: T;
    onValueChange: (value: T) => void;
    options: readonly { value: T; label: ReactNode; tint?: keyof typeof TINT }[];
    'aria-label': string;
    /** The light of every option that names none of its own. */
    tint?: keyof typeof TINT;
    /** A setting that cannot be changed yet: it is dimmed and takes no pointer or key. */
    disabled?: boolean;
    className?: string;
  };

/** A row of small mono buttons inside a track, of which exactly one is selected. */
export function Segmented<T extends string>({
  value,
  onValueChange,
  options,
  tone,
  stretch,
  tint = 'neutral',
  disabled = false,
  className,
  ...props
}: SegmentedProps<T>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      // Radix sends an empty string when the selected button is pressed again; one option always stays selected.
      onValueChange={(next) => next && onValueChange(next as T)}
      disabled={disabled}
      className={cn(trackVariants({ stretch }), disabled && 'opacity-45', className)}
      {...props}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className={cn(itemVariants({ tone }), TINT[option.tint ?? tint])}
        >
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
