import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

/**
 * The loading placeholder: a block the size of the content it stands for. It never spins; it breathes slowly, so a
 * wait reads as work under way (`skeleton-pulse`).
 */
export function Skeleton({ className, circle = false, ...props }: ComponentProps<'div'> & { circle?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn('skeleton-pulse bg-fill-2', circle ? 'rounded-full' : 'rounded-tag', className)}
      {...props}
    />
  );
}
