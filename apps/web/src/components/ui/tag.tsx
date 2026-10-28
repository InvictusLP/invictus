import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

const tagVariants = cva(
  'num inline-flex h-5 shrink-0 items-center rounded-tag px-1.5 font-medium text-caps uppercase tracking-wide',
  {
    variants: {
      tone: {
        neutral: 'bg-fill-3 text-fg-tag',
        pos: 'bg-pos/12 text-pos',
        neg: 'bg-neg/12 text-neg',
        bull: 'bg-bull/12 text-bull',
        bear: 'bg-bear/12 text-bear',
        // What is the user's own, such as "You" on Rewards and today on the calendar: a tint of the brand red.
        own: 'bg-accent/15 text-accent-hi',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

/**
 * A small uppercase label: a version or type (neutral), a state (pos, neg), a signed change (bull, bear), or what is the
 * user's own (own).
 */
export function Tag({ className, tone, ...props }: ComponentProps<'span'> & VariantProps<typeof tagVariants>) {
  return <span className={cn(tagVariants({ tone }), className)} {...props} />;
}
