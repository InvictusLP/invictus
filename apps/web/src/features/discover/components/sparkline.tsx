import { cn } from '@/lib/cn';

const WIDTH = 96;
const HEIGHT = 30;

/**
 * The price over the timeframe as one line, with no axes and no fill. Its colour says which way the period went. The
 * points are turned into screen coordinates here; that is drawing, and no figure is read back from it.
 */
export function Sparkline({ points }: { points: readonly string[] }) {
  const values = points.map(Number);
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const step = WIDTH / (values.length - 1);
  const path = values
    .map(
      (value, index) =>
        `${(index * step).toFixed(1)},${(HEIGHT - 2 - ((value - low) / span) * (HEIGHT - 4)).toFixed(1)}`,
    )
    .join(' ');
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      aria-hidden
      className="shrink-0 overflow-visible"
    >
      <polyline
        points={path}
        fill="none"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        className={cn(last > first ? 'stroke-bull' : last < first ? 'stroke-bear' : 'stroke-fg-dim')}
      />
    </svg>
  );
}
