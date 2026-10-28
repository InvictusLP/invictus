import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

/** A keyboard hint, for example the `/` in the search field. */
export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'num inline-flex h-5 min-w-5 items-center justify-center rounded-tag bg-fill-3 px-1.5 font-medium text-fg-soft text-meta',
        className,
      )}
      {...props}
    />
  );
}
