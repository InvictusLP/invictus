import { cn } from '@/lib/cn';

export const pendingText = (count: number) =>
  `${count} position${count === 1 ? '' : 's'} across your wallets can't be confirmed yet`;

/** How many open positions of the account the rows beside it leave out, whatever they are filtered by. */
export function PendingPositions({ count, className }: { count: number; className?: string }) {
  return count > 0 ? (
    <p role="status" className={cn('text-fg-soft text-meta', className)}>
      {pendingText(count)}
    </p>
  ) : null;
}
