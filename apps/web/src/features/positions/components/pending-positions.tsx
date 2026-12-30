import { cn } from '@/lib/cn';

export const pendingText = (count: number) =>
  count === 1 ? '1 position is still being read' : `${count} positions are still being read`;

/** How many open positions the rows, counts and totals beside it leave out; nothing while there is none. */
export function PendingPositions({ count, className }: { count: number; className?: string }) {
  return count > 0 ? (
    <p role="status" className={cn('text-fg-soft text-meta', className)}>
      {pendingText(count)}
    </p>
  ) : null;
}
