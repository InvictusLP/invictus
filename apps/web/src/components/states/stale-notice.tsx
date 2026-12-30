import { RotateCw, TriangleAlert } from 'lucide-react';
import { errorCase } from '@/api';
import { Button } from '@/components/ui/button';
import { formatMoment } from '@/lib/format';

/** Figures that could not be read again: they stay on screen, marked as old. The error is there for a screen reader. */
export function StaleNotice({ error }: { error: unknown }) {
  const { code, reason } = errorCase(error);
  return (
    <span role="alert" className="flex min-w-0 items-center gap-1.5 text-meta text-neg">
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">Not updating</span>
      <span className="sr-only">
        : {code} {reason}
      </span>
    </span>
  );
}

/** The same over a whole view, with the time of the figures (in milliseconds) and the way to ask again. */
export function StaleBar({ error, at, onRetry }: { error: unknown; at: number; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-panel bg-neg/8 py-1.5 pr-1.5 pl-4 inset-ring inset-ring-neg/30">
      <StaleNotice error={error} />
      <span className="num min-w-0 flex-1 truncate text-fg-soft text-meta">{formatMoment(at / 1000)}</span>
      <Button variant="ghost" size="icon" aria-label="Try again" onClick={onRetry}>
        <RotateCw aria-hidden />
      </Button>
    </div>
  );
}
