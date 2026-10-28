'use client';

import { type CSSProperties, Fragment, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { formatDay } from '@/lib/format';
import { ChartPath } from './chart-path.tsx';
import { usePlotMotion } from './use-plot-motion.ts';

/** One value a day, oldest first. Null is a day that has none: it is drawn as a gap, never as zero. */
type Values = readonly (number | null)[];

type ChartProps = {
  /** What the chart shows, read to a screen reader. */
  label: string;
  days: readonly string[];
  values: Values;
  /** Bars for a figure of each day by itself; an area for a figure that runs on from day to day. */
  kind: 'bars' | 'area';
  /** Days to mark on an area with a dot: the days something happened on. */
  marks?: readonly boolean[];
  /**
   * For bars, a second figure each day that is zero or below: the day is then drawn as two bars side by side, both
   * rising from zero, `values` in the colour of a gain and the size of this one in the colour of a loss, so the two
   * sides of a day are compared by their heights.
   */
  downs?: Values;
  /**
   * The line above the chart: the figures of the day pointed at, or, with no day pointed at (null), what the chart
   * is.
   */
  readout: (index: number | null) => ReactNode;
  /** The text of a value on the axis. */
  axis: (value: number) => string;
  /** A tall chart, for the one figure a view is about; or one that takes the height its place has left. */
  tall?: boolean;
  fill?: boolean;
};

/** The room at the right for the values of the axis, and under the plot for the days. */
const AXIS = 52;
const FOOT = 22;
const TOP = 6;
/** The lines of the grid and the days named under it, as parts of the plot. */
const PARTS = [0, 0.25, 0.5, 0.75, 1] as const;

/** The size of an element in pixels, measured again whenever it changes. Zero until it is measured. */
const useSize = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
};

/**
 * A chart of one figure a day, on one axis that holds zero, drawn at the size it has on screen. A grid of dashed
 * hairlines carries the axis, whose values stand at its right as in a price chart. A gain is in the colour of a
 * gain and a loss in the colour of a loss; the shade under a line and inside a bar only fades that colour out. The
 * values are turned into screen coordinates here; that is drawing, and no figure is read back from it: the exact
 * figures of a day are written above the chart as text.
 */
export function Chart({
  label,
  days,
  values,
  kind,
  marks,
  downs,
  readout,
  axis,
  tall = false,
  fill = false,
}: ChartProps) {
  const [ref, { width, height }] = useSize();
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const known = values.filter((value): value is number => value !== null);
  const split = kind === 'bars' && downs !== undefined;
  // A day in two is drawn by size: its loss rises from zero beside its gain.
  const extent = [
    ...known,
    ...(downs ?? []).filter((value): value is number => value !== null).map((value) => Math.abs(value)),
  ];

  let low = Math.min(...extent, 0);
  let high = Math.max(...extent, 0);
  // A flat series still needs a height to be drawn in.
  if (high === low) high += 1;
  // A little room above the highest and below the lowest value, so a mark never touches the edge of the grid.
  const room = (high - low) * 0.1;
  high += room;
  if (low < 0) low -= room;

  const plotWidth = Math.max(width - AXIS, 1);
  const plotHeight = Math.max(height - FOOT - TOP, 1);
  const step = plotWidth / Math.max(days.length, 1);
  const x = (index: number) => (index + 0.5) * step;
  const y = (value: number) => TOP + plotHeight - ((value - low) / (high - low)) * plotHeight;
  const last = days.length - 1;
  const end = values.findLastIndex((value) => value !== null);
  const loss = (values[end] ?? 0) < 0;
  const tone = loss ? 'text-bear' : 'text-bull';

  // The runs of days that have a value: a line is drawn through each run and broken at a gap.
  const runs: { index: number; value: number }[][] = [];
  values.forEach((value, index) => {
    if (value === null) return;
    const run = values[index - 1] === null || index === 0 ? undefined : runs[runs.length - 1];
    if (run) run.push({ index, value });
    else runs.push([{ index, value }]);
  });
  const line = (run: { index: number; value: number }[]) =>
    run.map((point, at) => `${at === 0 ? 'M' : 'L'}${x(point.index).toFixed(1)},${y(point.value).toFixed(1)}`).join('');
  // Bars as wide as a day leaves room for, with a gap between them; a day drawn in two has the most to show.
  // A day in two fills the room of its day: two bars with a pixel between them, and a gap to the next day that grows
  // with the room but stays small, so the bars are wide for 7 days and on a wide screen, and still read for 30 days
  // on a phone.
  const dayGap = Math.min(Math.max(step * 0.12, 2), 28);
  const barWidth = split ? Math.min(Math.max((step - dayGap - 1) / 2, 1), 96) : Math.min(Math.max(step * 0.62, 2), 22);
  const plot = usePlotMotion(
    `${kind}:${days[0]}:${days.at(-1)}`,
    `${width}:${height}`,
    y(0),
    // The bars carry their own motion (`plot-bar`); the plot moves only for a line.
    kind === 'area' && width > 0 && known.length > 0,
    `${values.join(',')}:${downs?.join(',') ?? ''}`,
  );
  const at = active === null ? null : (values[active] ?? null);

  return (
    <figure className={cn('flex min-w-0 flex-col gap-2', fill && 'min-h-0 flex-1')}>
      <figcaption className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 text-meta">
        {readout(active)}
      </figcaption>
      <div
        ref={ref}
        role="img"
        aria-label={label}
        className={cn('relative w-full', fill ? 'min-h-56 flex-1' : tall ? 'h-80' : 'h-56')}
        onPointerMove={(event) => {
          const left = event.clientX - event.currentTarget.getBoundingClientRect().left;
          setActive(left > plotWidth ? null : Math.min(last, Math.max(0, Math.floor(left / step))));
        }}
        onPointerLeave={() => setActive(null)}
      >
        {width === 0 || known.length === 0 ? (
          known.length === 0 && width > 0 ? (
            <p className="content-enter absolute inset-0 flex items-center justify-center text-fg-soft text-meta">
              No day of this period has a value
            </p>
          ) : null
        ) : (
          <>
            <svg aria-hidden width={width} height={height} className="absolute inset-0">
              <defs>
                {/* The shade under the line: its own colour, fading out downward. */}
                <linearGradient id={`${id}area`} x1="0" y1="0" x2="0" y2="1" className={tone}>
                  <stop offset="0" stopColor="currentColor" stopOpacity="0.26" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              {PARTS.map((part) => {
                const lineY = TOP + part * plotHeight;
                return (
                  <g key={part}>
                    <line x1="0" x2={plotWidth} y1={lineY} y2={lineY} strokeDasharray="2 5" className="stroke-line" />
                    <text x={plotWidth + 10} y={lineY + 3.5} className="num fill-fg-dim text-caps">
                      {axis(high - part * (high - low))}
                    </text>
                  </g>
                );
              })}
              {[...new Set(PARTS.map((part) => Math.round(part * last)))].map((index) => (
                <text
                  key={index}
                  x={Math.min(Math.max(x(index), 20), plotWidth - 20)}
                  y={height - 5}
                  textAnchor="middle"
                  className="num fill-fg-dim text-caps"
                >
                  {formatDay(days[index] ?? '')}
                </text>
              ))}
              {low < 0 ? <line x1="0" x2={plotWidth} y1={y(0)} y2={y(0)} className="stroke-line-hover" /> : null}
              {active !== null ? (
                <line
                  x1={x(active)}
                  x2={x(active)}
                  y1={TOP}
                  y2={TOP + plotHeight}
                  strokeDasharray="3 3"
                  className="stroke-ring"
                />
              ) : null}
              <svg aria-hidden width={plotWidth} height={height} overflow="hidden">
                <g ref={plot} data-chart-plot>
                  {kind === 'area'
                    ? runs.map((run) => {
                        const first = run[0];
                        const final = run[run.length - 1];
                        if (!first || !final) return null;
                        return (
                          <g key={first.index} className={tone}>
                            <ChartPath
                              geometryKey={`${width}:${height}`}
                              d={`${line(run)}L${x(final.index).toFixed(1)},${y(0).toFixed(1)}L${x(first.index).toFixed(1)},${y(0).toFixed(1)}Z`}
                              fill={`url(#${id}area)`}
                            />
                            <ChartPath
                              geometryKey={`${width}:${height}`}
                              d={line(run)}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                            />
                          </g>
                        );
                      })
                    : null}
                  {kind === 'area'
                    ? values.map((value, index) =>
                        value !== null && (marks?.[index] || index === end) ? (
                          <circle
                            key={days[index]}
                            cx={x(index)}
                            cy={y(value)}
                            r={index === end ? 4 : 2.5}
                            className={cn(
                              'stroke-panel',
                              loss ? 'fill-bear' : 'fill-bull',
                              index === end && 'stroke-2',
                            )}
                          />
                        ) : null,
                      )
                    : null}
                </g>
              </svg>
              {kind === 'area' && active !== null && at !== null ? (
                <circle cx={x(active)} cy={y(at)} r="4.5" className="fill-white stroke-2 stroke-panel" />
              ) : null}
            </svg>
            {kind === 'bars' ? (
              // The bars are kept by slot, not by day, as in the earlier terminal: a new period moves the bars already
              // drawn to their new place and size, and only the slots it adds rise from zero.
              <div
                aria-hidden
                className="pointer-events-none absolute top-0 left-0 h-(--plot-h) w-(--plot-w) overflow-hidden"
                style={{ '--plot-w': `${plotWidth}px`, '--plot-h': `${height}px` } as CSSProperties}
              >
                {values.map((value, index) => {
                  const common = {
                    width: barWidth,
                    base: y(0),
                    lag: Math.min(index * 8, 160),
                    dim: active !== null && active !== index,
                  };
                  if (!split) {
                    const size = value ?? 0;
                    return (
                      <PlotBar
                        // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its slot, so a new period moves it instead of drawing it again.
                        key={index}
                        {...common}
                        tone={size > 0 ? 'bg-linear-to-b from-bull to-bull/42' : 'bg-linear-to-t from-bear to-bear/42'}
                        left={x(index) - barWidth / 2}
                        top={Math.min(y(size), y(0))}
                        // A day with a small result is still a day with one: its bar keeps a visible height.
                        height={size === 0 ? 0 : Math.max(Math.abs(y(size) - y(0)), 2)}
                      />
                    );
                  }
                  const gain = value ?? 0;
                  const loss = Math.abs(downs?.[index] ?? 0);
                  // Both sides side by side; a day with one side has its bar in the middle, so it leaves no hole. A
                  // small side is still a side: its bar keeps a visible height.
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its slot, so a new period moves it instead of drawing it again.
                    <Fragment key={index}>
                      <PlotBar
                        {...common}
                        tone="bg-linear-to-b from-bull to-bull/42"
                        left={loss > 0 ? x(index) - barWidth - 0.5 : x(index) - barWidth / 2}
                        top={y(gain)}
                        height={gain === 0 ? 0 : Math.max(y(0) - y(gain), 2)}
                      />
                      <PlotBar
                        {...common}
                        tone="bg-linear-to-b from-bear to-bear/42"
                        left={gain > 0 ? x(index) + 0.5 : x(index) - barWidth / 2}
                        top={y(loss)}
                        height={loss === 0 ? 0 : Math.max(y(0) - y(loss), 2)}
                      />
                    </Fragment>
                  );
                })}
              </div>
            ) : null}
          </>
        )}
      </div>
    </figure>
  );
}

type PlotBarProps = {
  tone: string;
  left: number;
  top: number;
  width: number;
  height: number;
  base: number;
  lag: number;
  dim: boolean;
};

/** One bar of the chart, placed in pixels through the variables `plot-bar` reads; a bar of no height is hidden. */
function PlotBar({ tone, left, top, width, height, base, lag, dim }: PlotBarProps) {
  return (
    <span
      className={cn('plot-bar absolute', tone, height === 0 && 'opacity-0', dim && 'opacity-40')}
      style={
        {
          '--x': `${left}px`,
          '--y': `${top}px`,
          '--w': `${width}px`,
          '--h': `${height}px`,
          '--base': `${base}px`,
          '--lag': `${lag}ms`,
        } as CSSProperties
      }
    />
  );
}

/** One figure of the readout: its name and its value as text. With a swatch it is also the legend of a series. */
export function ReadoutItem({ swatch, label, children }: { swatch?: string; label: string; children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {swatch ? <span aria-hidden className={cn('size-2 shrink-0 rounded-full', swatch)} /> : null}
      <span className="text-fg-muted">{label}</span>
      {children}
    </span>
  );
}

/** The day the readout is of. */
export function ReadoutDay({ day }: { day: string | undefined }) {
  return <span className="num font-medium text-white">{formatDay(day ?? '') ?? '—'}</span>;
}
