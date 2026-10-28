'use client';

import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useMediaQuery } from '@/hooks';
import { cn } from '@/lib/cn';

/** One day of the map: its date, and its result as a number for the tint, or null when it was not valued. */
type Cell = { day: string; value: number | null };

type HeatmapProps = {
  /** What the map shows, read to a screen reader. */
  label: string;
  /** The days, oldest first, without a gap between them. */
  cells: readonly Cell[];
  /** The line above the map: the day pointed at, or, with none (null), what the map is. */
  head: (index: number | null) => ReactNode;
};

/** The size of a square and the room between two, the room at the left for the weekdays and above for the months. */
const SIZE = 14;
const STEP = 18;
const LEFT = 22;
const TOP = 16;
/** The weeks a phone shows, the newest: all 26 would make each square a few pixels wide. */
const PHONE_WEEKS = 13;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
// A day by the size of its result against the largest of the map: three steps each way.
const GAIN = ['fill-bull/30', 'fill-bull/60', 'fill-bull'] as const;
const LOSS = ['fill-bear/30', 'fill-bear/60', 'fill-bear'] as const;

/** The place of a UTC day in its week, Monday first. */
const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * The days of an account as a map of squares: a column a week, Monday at the top, the newest week at the right. A
 * day that closed with a gain is green and one that closed with a loss is red, stronger the larger it was against
 * the largest day of the map; a day that closed nothing is a faint square. It shows the rhythm of an account at a
 * glance: its streaks, its quiet weeks, and how often it is right.
 */
export function Heatmap({ label, cells, head }: HeatmapProps) {
  const field = useRef<SVGSVGElement>(null);
  const dates = cells.map((cell) => cell.day).join(',');
  useLayoutEffect(() => {
    if (!dates) return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    if (media.matches) return;
    const squares = Array.from(field.current?.querySelectorAll('rect') ?? []);
    // Shuffle only the reveal order; dates and values stay in their real calendar slots.
    for (let i = squares.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const left = squares[i];
      const right = squares[j];
      if (left && right) {
        squares[i] = right;
        squares[j] = left;
      }
    }
    const animations = squares.map((square, index) =>
      square.animate(
        [
          { opacity: 0, transform: 'scale(0.65)' },
          { opacity: 1, transform: 'scale(1)' },
        ],
        {
          duration: 280,
          delay: (index / Math.max(1, squares.length - 1)) * 360,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          fill: 'backwards',
        },
      ),
    );
    const stop = () => {
      for (const animation of animations) animation.cancel();
    };
    media.addEventListener('change', stop);
    return () => {
      stop();
      media.removeEventListener('change', stop);
    };
  }, [dates]);
  const [active, setActive] = useState<number | null>(null);
  const lead = cells[0] ? weekday(cells[0].day) : 0;
  const all = Math.ceil((lead + cells.length) / 7);
  const phone = !useMediaQuery('(width >= 768px)');
  const weeks = phone ? Math.min(all, PHONE_WEEKS) : all;
  // The first column shown: on a phone the older weeks are left out, and the rest move to the left.
  const first = all - weeks;
  const largest = Math.max(...cells.map((cell) => Math.abs(cell.value ?? 0)), 1);
  const fill = (value: number | null) => {
    if (value === null) return 'fill-fill-1';
    if (value === 0) return 'fill-fill-3';
    const step = Math.abs(value) > largest * 0.5 ? 2 : Math.abs(value) > largest * 0.15 ? 1 : 0;
    return value > 0 ? GAIN[step] : LOSS[step];
  };
  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <figcaption className="flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-meta">
        {head(active)}
      </figcaption>
      <svg
        ref={field}
        role="img"
        aria-label={label}
        viewBox={`0 0 ${LEFT + weeks * STEP - (STEP - SIZE)} ${TOP + 7 * STEP - (STEP - SIZE)}`}
        className="h-auto w-full"
        onPointerLeave={() => setActive(null)}
      >
        {['Mon', 'Wed', 'Fri'].map((name, at) => (
          <text key={name} x="0" y={TOP + at * 2 * STEP + 9.5} fontSize="6.5" className="num fill-fg-dim">
            {name}
          </text>
        ))}
        {cells.map((cell, index) => {
          const place = lead + index;
          const column = Math.floor(place / 7) - first;
          if (column < 0) return null;
          // A month is named over the column its first day is in.
          const month = cell.day.endsWith('-01') ? MONTHS[Number(cell.day.slice(5, 7)) - 1] : null;
          return (
            <g key={cell.day}>
              {month ? (
                <text x={LEFT + column * STEP} y="8" fontSize="6.5" className="num fill-fg-dim">
                  {month}
                </text>
              ) : null}
              <rect
                x={LEFT + column * STEP}
                y={TOP + (place % 7) * STEP}
                width={SIZE}
                height={SIZE}
                rx="3"
                onPointerEnter={() => setActive(index)}
                className={cn('heatmap-cell', fill(cell.value), active === index && 'stroke-white')}
                // The weeks come in one after another, from the oldest, as one sweep across the year.
                style={{ '--lag': `${(column / weeks) * 0.4}s` } as CSSProperties}
              />
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
