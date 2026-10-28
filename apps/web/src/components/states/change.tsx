import { Triangle } from 'lucide-react';
import { cn } from '@/lib/cn';
import { formatChange } from '@/lib/format';

export type Direction = 'up' | 'down' | 'flat';

/** Which way a change in percent went, read from its sign. */
const directionOf = (percent: string | null): Direction => {
  const text = percent === null ? null : formatChange(percent);
  return text?.startsWith('+') ? 'up' : text?.startsWith('-') ? 'down' : 'flat';
};

const TONE: Record<Direction, string> = { up: 'text-bull', down: 'text-bear', flat: 'text-fg-dim' };

/**
 * The triangle that says which way a figure went, in a slot of fixed width. The slot is there even when nothing is
 * drawn in it, so every figure of a column ends at the same place and the triangles form one straight line.
 */
export function DirectionMark({ direction }: { direction: Direction }) {
  return (
    <span aria-hidden className={cn('inline-flex w-2.5 shrink-0 justify-center', TONE[direction])}>
      {direction === 'flat' ? null : (
        <Triangle className={cn('size-2 fill-current', direction === 'down' && 'rotate-180')} />
      )}
    </span>
  );
}

/**
 * A signed change in percent, coloured by its sign, with a slot for a triangle to its right. The sign says the
 * direction, so the colour is never the only signal. `mark` is the triangle to draw: by default the direction of the
 * change itself, and a caller that marks only a figure that has just moved passes that instead.
 */
export function Change({ percent, mark, className }: { percent: string; mark?: Direction; className?: string }) {
  const text = formatChange(percent);
  if (text === null) return null;
  const direction = directionOf(percent);
  return (
    <span
      className={cn('num inline-flex items-center gap-1 whitespace-nowrap font-medium', TONE[direction], className)}
    >
      {text}
      <DirectionMark direction={mark ?? direction} />
    </span>
  );
}
