import { LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/cn';

/** One progress indicator per loading region, beside its placeholders. */
export function LoadingSpinner({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <span
      role="status"
      className={cn(
        'pointer-events-none inline-flex items-center justify-center rounded-full bg-panel/90 p-1.5 text-fg-soft',
        className,
      )}
    >
      <LoaderCircle aria-hidden className="size-4 animate-spin" />
      <span className="sr-only">{label}</span>
    </span>
  );
}
