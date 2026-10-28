'use client';

import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { Depth } from '@/internal/schemas/public';
import { cn } from '@/lib/cn';
import { formatPrice } from '@/lib/format';
import { shownNumber } from '@/lib/measured';
import { type Grid, moveEdge, type PriceRange, priceText, stepEdge } from '../model/deposit';

const BARS = 84;
const GRIP = { width: 10, height: 28 };
const HIT = 22;
/** The most columns the map draws; past it, neighbouring bins share one. A tick pool's view is cut in `TICK_COLUMNS`. */
const MOST_COLUMNS = 120;
const TICK_COLUMNS = 72;
/** A tick pool's map is measured in steps of 0.1% of price; it has no bins of its own. */
const TICK_STEP = 0.001;
/** The room either side of the range and the price, as a part of their width, and the least, in bins or in steps. */
const SPARE = 0.3;
const LEAST_SPARE = { bins: 4, ticks: 20 } as const;
/** How fast a tick pool's liquidity fades past the last bin it reports (`exp(-3.2 d)`). */
const FADE = 3.2;
/** How much of the way to its new frame the view moves each frame. */
const EASE = 0.18;
const KEYS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -10,
  PageUp: 10,
};

const label = (value: number) => {
  const text = priceText(value);
  return text ? (formatPrice(text) ?? text) : '—';
};

/** A view of the map, as positions on its scale at its two ends: bin indices on a bin pool, 0.1% steps elsewhere. */
type View = { from: number; to: number };
type Gesture = { kind: 'low' | 'high' } | { kind: 'move'; startX: number; start: PriceRange };

type RangeMapProps = {
  bins: Depth['bins'];
  price: number;
  range: PriceRange;
  grid: Exclude<Grid, { kind: 'none' }>;
  onChange: (range: PriceRange) => void;
};

/**
 * The range on a map of the pool's liquidity, alike on every pool with a range to place (owner, 2026-10-22, for a bin
 * pool; 2026-10-23, for every kind, as Meteora's zooms). The map frames the range and the price with room either side,
 * so it zooms in as the range narrows and out as it widens, gliding to its new frame rather than jumping; the room left
 * either side is where an edge is dragged to widen the range further. While a drag lasts the map stands still under
 * the pointer, and an edge can be drawn out past its end. The range is a window over the bars: its two grips resize
 * it, and the window dragged moves it, its width kept. A press on the map brings the nearer edge there.
 *
 * By the kind of pool: on a bin pool (a liquidity book) the scale is its bins, a column each or a few side by side,
 * and the range moves by whole bins and never lets go of the active bin. On a tick pool (concentrated liquidity) the
 * scale is the log of price, the liquidity it reports drawn in even columns and fading out past its ends, and the
 * range moves freely, on one side of the price too. From the keyboard each grip steps a bin or a percent, and the
 * window moves as far.
 */
export function RangeMap({ bins, price, range, grid, onChange }: RangeMapProps) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(320);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [focus, setFocus] = useState<'low' | 'high' | 'move' | null>(null);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The scale: a bin pool's bins from its origin, or 0.1% steps of price.
  const binned = grid.kind === 'bins';
  const origin = binned ? grid.origin : 1;
  const factor = Math.log(1 + (binned ? grid.step : TICK_STEP));
  const at = (value: number) => Math.log(value / origin) / factor;
  const valueAt = (position: number) => origin * Math.exp(position * factor);
  // Where the price stands: its whole bin on a bin pool, a point elsewhere.
  const spot = binned ? Math.floor(at(price)) : at(price);
  const spotEnd = binned ? spot + 1 : spot;
  const from = binned ? Math.round(at(range.low)) : at(range.low);
  const to = binned ? Math.round(at(range.high)) : at(range.high);

  // The frame the map moves to: the range and the price, with room either side.
  const target = useMemo((): View => {
    const low = Math.min(from, spot);
    const high = Math.max(to, spotEnd);
    const spare = Math.max(LEAST_SPARE[binned ? 'bins' : 'ticks'], (high - low) * SPARE);
    return { from: low - spare, to: high + spare };
  }, [from, to, spot, spotEnd, binned]);

  // The view glides to the frame, a part of the way each frame, and stands still while a drag lasts.
  const [view, setView] = useState<View>(target);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    if (gesture) return;
    let frame = 0;
    const step = () => {
      const current = viewRef.current;
      const near = (target.to - target.from) * 0.002;
      if (Math.abs(current.from - target.from) < near && Math.abs(current.to - target.to) < near) {
        setView(target);
        return;
      }
      setView({
        from: current.from + (target.from - current.from) * EASE,
        to: current.to + (target.to - current.to) * EASE,
      });
      frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [target, gesture]);

  const span = Math.max(1e-6, view.to - view.from);
  const xAt = (position: number) => ((position - view.from) / span) * width;

  // The pool's liquidity: by bin on a bin pool, as the bins it reports elsewhere. A bin without a value to show is left
  // out, drawn as a gap like any price with no bin, never as a measured empty one.
  const data = useMemo(
    () =>
      bins.flatMap((bin) => {
        const value = shownNumber(bin.valueUsd);
        return value === null ? [] : [{ low: Number(bin.low), high: Number(bin.high), value }];
      }),
    [bins],
  );
  const byBin = useMemo(() => {
    const map = new Map<number, number>();
    if (!binned) return map;
    for (const bin of data) {
      const middle = Math.sqrt(bin.low * bin.high);
      if (middle > 0) map.set(Math.floor(Math.log(middle / origin) / factor), bin.value);
    }
    return map;
  }, [data, binned, origin, factor]);
  // The columns of the view: a few bins to one when many are in sight; on a tick pool even slices of the view.
  const columns = (() => {
    if (binned) {
      const first = Math.floor(view.from);
      const last = Math.ceil(view.to);
      const group = Math.max(1, Math.ceil((last - first) / MOST_COLUMNS));
      return Array.from({ length: Math.ceil((last - first) / group) }, (_, index) => {
        const start = first + index * group;
        let value = 0;
        for (let bin = start; bin < start + group; bin += 1) value = Math.max(value, byBin.get(bin) ?? 0);
        return { start, end: start + group, value };
      });
    }
    const wide = span / TICK_COLUMNS;
    const firstBin = data[0];
    const lastBin = data[data.length - 1];
    const first = Math.floor(view.from / wide);
    return Array.from({ length: TICK_COLUMNS + 2 }, (_, index) => {
      const start = (first + index) * wide;
      const end = start + wide;
      const low = valueAt(start);
      const high = valueAt(end);
      const middle = Math.sqrt(low * high);
      const over = data.filter((bin) => bin.high > low && bin.low < high);
      const value = over.length
        ? Math.max(...over.map((bin) => bin.value))
        : firstBin && middle < firstBin.low
          ? firstBin.value * Math.exp(-FADE * Math.log(firstBin.low / middle))
          : lastBin && middle > lastBin.high
            ? lastBin.value * Math.exp(-FADE * Math.log(middle / lastBin.high))
            : 0;
      return { start, end, value };
    });
  })();
  const largest = Math.max(1e-12, ...columns.map((column) => column.value));

  const positionAt = (clientX: number) => {
    const rect = svg.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return spot;
    return view.from + ((clientX - rect.left) / rect.width) * span;
  };
  const priceAt = (clientX: number) => valueAt(positionAt(clientX));
  // The range moved, its width kept: by whole bins on a bin pool, never so far that it lets go of the active bin;
  // freely elsewhere.
  const shift = (start: PriceRange, by: number): PriceRange => {
    if (!binned) return { low: start.low * Math.exp(by * factor), high: start.high * Math.exp(by * factor) };
    const low = Math.round(at(start.low));
    const high = Math.round(at(start.high));
    const kept = Math.min(spot - low, Math.max(spot + 1 - high, Math.round(by)));
    return { low: valueAt(low + kept), high: valueAt(high + kept) };
  };

  const grab = (edge: 'low' | 'high') => (event: PointerEvent<SVGGElement>) => {
    event.preventDefault();
    event.stopPropagation();
    svg.current?.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    setGesture({ kind: edge });
  };
  const holdWindow = (event: PointerEvent<SVGRectElement>) => {
    event.preventDefault();
    event.stopPropagation();
    svg.current?.setPointerCapture(event.pointerId);
    setGesture({ kind: 'move', startX: event.clientX, start: range });
  };
  // A press on the map, off the window, brings the nearer edge there and keeps hold of it.
  const place = (event: PointerEvent<SVGSVGElement>) => {
    const value = priceAt(event.clientX);
    const edge = Math.abs(Math.log(value / range.low)) <= Math.abs(Math.log(value / range.high)) ? 'low' : 'high';
    onChange(moveEdge(grid, range, edge, value, price));
    svg.current?.setPointerCapture(event.pointerId);
    setGesture({ kind: edge });
  };
  const follow = (event: PointerEvent<SVGSVGElement>) => {
    if (!gesture) return;
    if (gesture.kind === 'move') {
      const next = shift(gesture.start, ((event.clientX - gesture.startX) / width) * span);
      if (next.low !== range.low) onChange(next);
      return;
    }
    onChange(moveEdge(grid, range, gesture.kind, priceAt(event.clientX), price));
  };
  const release = () => setGesture(null);

  const nudge = (edge: 'low' | 'high') => (event: KeyboardEvent<SVGGElement>) => {
    const steps = KEYS[event.key];
    if (steps === undefined) return;
    event.preventDefault();
    let next = range;
    for (let index = 0; index < Math.abs(steps); index += 1)
      next = stepEdge(grid, next, edge, steps > 0 ? 1 : -1, price);
    onChange(next);
  };
  // A key moves the window a bin on a bin pool, a percent (ten steps) elsewhere.
  const slide = (event: KeyboardEvent<SVGGElement>) => {
    const steps = KEYS[event.key];
    if (steps === undefined) return;
    event.preventDefault();
    onChange(shift(range, binned ? steps : steps * 10));
  };

  const lowX = xAt(from);
  const highX = xAt(to);
  const priceX = xAt(at(price));
  const middle = BARS / 2;
  const unit = binned ? 1 : 10;

  return (
    <div className="flex flex-col gap-1.5 select-none">
      <div ref={box} className="overflow-hidden rounded-panel bg-well inset-ring inset-ring-line">
        <svg
          ref={svg}
          role="presentation"
          width={width}
          height={BARS}
          viewBox={`0 0 ${width} ${BARS}`}
          className="block cursor-pointer touch-none"
          onPointerDown={place}
          onPointerMove={follow}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
        >
          {/* The depth rises from its foot once, as the map first shows; a new view does not draw it again. */}
          <g className="rise">
            {columns.map((column) => {
              const left = xAt(column.start);
              const wide = xAt(column.end) - left;
              const tall = Math.max(2, (column.value / largest) ** 0.6 * (BARS - 10));
              const inside = column.end > from && column.start < to;
              const side = column.end <= spot ? 'quote' : column.start >= spotEnd ? 'base' : 'price';
              return (
                <rect
                  key={column.start}
                  x={left + (wide > 3 ? 0.4 : 0)}
                  y={BARS - tall}
                  width={Math.max(0.6, wide - (wide > 3 ? 0.8 : 0.2))}
                  height={tall}
                  className={cn(
                    'transition-colors duration-150 ease-ui',
                    !inside
                      ? 'fill-fill-5'
                      : side === 'quote'
                        ? 'fill-mix-quote/80'
                        : side === 'base'
                          ? 'fill-mix-base/60'
                          : 'fill-white',
                  )}
                />
              );
            })}
          </g>

          <g
            role="slider"
            tabIndex={0}
            aria-label="Move the range"
            aria-valuemin={Math.floor((view.from - spot) / unit)}
            aria-valuemax={Math.ceil((view.to - spot) / unit)}
            aria-valuenow={Math.round((from - spot) / unit)}
            aria-valuetext={`${label(range.low)} to ${label(range.high)}`}
            className="outline-none"
            onKeyDown={slide}
            onFocus={() => setFocus('move')}
            onBlur={() => setFocus((current) => (current === 'move' ? null : current))}
          >
            <rect
              x={lowX}
              y={0.5}
              width={Math.max(2, highX - lowX)}
              height={BARS - 1}
              rx={4}
              strokeWidth={focus === 'move' ? 2 : 1}
              onPointerDown={holdWindow}
              className={cn(
                'fill-range/8 stroke-range/60',
                gesture?.kind === 'move' ? 'cursor-grabbing' : 'cursor-grab',
              )}
            />
          </g>

          <line
            x1={priceX}
            x2={priceX}
            y1={0}
            y2={BARS}
            strokeDasharray="2 3"
            className="pointer-events-none stroke-white/80"
          />

          {(['low', 'high'] as const).map((edge) => {
            const x = edge === 'low' ? lowX : highX;
            const holding = gesture?.kind === edge;
            return (
              <g
                key={edge}
                role="slider"
                tabIndex={0}
                aria-label={edge === 'low' ? 'Min price' : 'Max price'}
                aria-valuemin={0}
                aria-valuemax={Number.MAX_SAFE_INTEGER}
                aria-valuenow={range[edge]}
                aria-valuetext={label(range[edge])}
                aria-orientation="horizontal"
                className="cursor-ew-resize outline-none"
                onPointerDown={grab(edge)}
                onKeyDown={nudge(edge)}
                onFocus={() => setFocus(edge)}
                onBlur={() => setFocus((current) => (current === edge ? null : current))}
              >
                <rect x={x - HIT / 2} y={0} width={HIT} height={BARS} className="fill-transparent" />
                {focus === edge || holding ? (
                  <rect
                    x={x - GRIP.width / 2 - 3}
                    y={middle - GRIP.height / 2 - 3}
                    width={GRIP.width + 6}
                    height={GRIP.height + 6}
                    rx={6}
                    className="fill-range/20"
                  />
                ) : null}
                <rect
                  x={x - GRIP.width / 2}
                  y={middle - GRIP.height / 2}
                  width={GRIP.width}
                  height={GRIP.height}
                  rx={3}
                  className="fill-range"
                />
                <line x1={x - 1.5} x2={x - 1.5} y1={middle - 6} y2={middle + 6} className="stroke-on-range/70" />
                <line x1={x + 1.5} x2={x + 1.5} y1={middle - 6} y2={middle + 6} className="stroke-on-range/70" />
              </g>
            );
          })}
        </svg>
      </div>
      <div className="num flex items-center justify-between text-fg-dim text-meta">
        <span>{label(valueAt(view.from))}</span>
        <span>
          Price <span className="text-white">{label(price)}</span>
        </span>
        <span>{label(valueAt(view.to))}</span>
      </div>
    </div>
  );
}
