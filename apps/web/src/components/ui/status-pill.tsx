import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

const pillVariants = cva(
  'inline-flex h-5 shrink-0 items-center whitespace-nowrap gap-1.5 rounded-pill px-2 font-medium text-meta',
  {
    variants: {
      tone: {
        pos: 'bg-pos/10 text-pos',
        neg: 'bg-neg/10 text-neg',
        caution: 'bg-caution/10 text-caution',
        neutral: 'bg-fill-3 text-fg-soft',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

type StatusPillProps = ComponentProps<'span'> & VariantProps<typeof pillVariants> & { live?: boolean };

/** A status in a word with a dot beside it, so colour is never the only signal. `live` pulses the dot. */
export function StatusPill({ className, tone, live = false, children, ...props }: StatusPillProps) {
  return (
    <span className={cn(pillVariants({ tone }), className)} {...props}>
      <span aria-hidden className={cn('size-1.25 rounded-full bg-current', live && 'animate-live')} />
      {children}
    </span>
  );
}
