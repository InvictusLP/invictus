'use client';

import type { PriceAxisTickContext } from '@luxalgo/vela';
import { type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { formatPrice } from '@/lib/format';
import { type PriceRange, priceText } from '../model/deposit';

/** How the chart's price pane maps prices to its height: the y of its highest and lowest visible price. */
export type Scale = { max: number; min: number; top: number; bottom: number; log: boolean; height: number };

/** The scale of a price pane as the chart's axis reports it, or `current` when nothing in it changed. */
export const scaleFrom = (context: PriceAxisTickContext, current: Scale | null): Scale => {
  const next = {
    max: context.max,
    min: context.min,
    top: context.priceToY(context.max),
    bottom: context.priceToY(context.min),
    log: context.log,
    height: context.height,
  };
  return current && (Object.keys(next) as (keyof Scale)[]).every((key) => current[key] === next[key]) ? current : next;
};

/** A price's y in the pane, and back, between the two prices the axis gave, on its log or linear scale. */
export const along = (scale: Scale) => {
  const f = (price: number) => (scale.log ? Math.log(Math.max(price, 1e-30)) : price);
  const span = f(scale.max) - f(scale.min) || 1;
  return {
    y: (price: number) => scale.bottom + ((f(price) - f(scale.min)) / span) * (scale.top - scale.bottom),
    price: (y: number) => {
      const value = f(scale.min) + ((y - scale.bottom) / (scale.top - scale.bottom || 1)) * span;
      return scale.log ? Math.exp(value) : value;
    },
  };
};

/** The arrow keys move a handle a tenth of a percent; Page Up and Down a percent. */
const KEYS: Record<string, number> = { ArrowUp: 0.001, ArrowDown: -0.001, PageUp: 0.01, PageDown: -0.01 };
/** The least room kept between the band and the pane's top and bottom when a handle is off screen. */
const EDGE = 10;

const label = (value: number) => {
  const text = priceText(value);
  return text ? (formatPrice(text) ?? text) : '—';
};

type RangeBandProps = {
  /** The element the chart is drawn in: the band lies over its price pane. */
  host: RefObject<HTMLDivElement | null>;
  scale: Scale;
  range: PriceRange;
  onEdge: (edge: 'low' | 'high', price: number) => void;
  /** Told while a handle is held, so the chart's scale is kept still under it. */
  onDragging: (dragging: boolean) => void;
};

/** The price pane's place in the chart: its canvas, where the library draws the pane and its axis. */
export function usePaneFrame(host: RefObject<HTMLDivElement | null>) {
  const [frame, setFrame] = useState<{ left: number; top: number; width: number } | null>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const canvas = element.querySelector('canvas');
      if (!canvas) return setFrame(null);
      const outer = element.getBoundingClientRect();
      const inner = canvas.getBoundingClientRect();
      setFrame({ left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [host]);
  return frame;
}

/**
 * The range being chosen, over the candles (owner, 2026-10-15: a range picker with its area coloured, not two drawn
 * lines). A band in a faint `--pos` wash across the price pane from Min to Max, with a 1px edge at each end and a
 * handle at the right, over the price axis, that names the edge and its price: a slider of its own, dragged up and
 * down or moved by the arrow keys. A handle whose price is off screen waits at the pane's edge. The band takes no
 * pointer, so the chart still pans and zooms through it. The chart gives no public way to map a price to its pane; its
 * price axis does (`priceAxis.ticks`, `OFFICIAL` 0.8.3), so the band follows the axis it was last drawn with.
 */
export function RangeBand({ host, scale, range, onEdge, onDragging }: RangeBandProps) {
  const frame = usePaneFrame(host);
  const [held, setHeld] = useState<'low' | 'high' | null>(null);
  if (!frame) return null;

  const map = along(scale);
  const clamp = (y: number) => Math.max(EDGE, Math.min(scale.height - EDGE, y));
  const highY = clamp(map.y(range.high));
  const lowY = clamp(map.y(range.low));
  const priceAt = (clientY: number) => {
    const rect = host.current?.getBoundingClientRect();
    return rect ? map.price(clientY - rect.top - frame.top) : null;
  };

  const grab = (edge: 'low' | 'high') => (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    setHeld(edge);
    onDragging(true);
  };
  const follow = (edge: 'low' | 'high') => (event: PointerEvent<HTMLButtonElement>) => {
    if (held !== edge) return;
    const price = priceAt(event.clientY);
    if (price !== null && price > 0) onEdge(edge, price);
  };
  const release = () => {
    setHeld(null);
    onDragging(false);
  };
  const nudge = (edge: 'low' | 'high') => (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = KEYS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    onEdge(edge, range[edge] * (1 + step));
  };

  return (
    <div
      className="pointer-events-none absolute top-(--top) left-(--left) z-10 h-(--height) w-(--width)"
      style={
        {
          '--left': `${frame.left}px`,
          '--top': `${frame.top}px`,
          '--width': `${frame.width}px`,
          '--height': `${scale.height}px`,
        } as CSSProperties
      }
    >
      <div
        className="absolute inset-x-0 top-(--top) h-(--height) border-range/70 border-y bg-range/8"
        style={{ '--top': `${highY}px`, '--height': `${Math.max(0, lowY - highY)}px` } as CSSProperties}
      />
      {(['high', 'low'] as const).map((edge) => {
        const y = edge === 'high' ? highY : lowY;
        return (
          <button
            key={edge}
            type="button"
            role="slider"
            aria-label={edge === 'low' ? 'Min price' : 'Max price'}
            aria-orientation="vertical"
            aria-valuenow={range[edge]}
            aria-valuetext={label(range[edge])}
            onPointerDown={grab(edge)}
            onPointerMove={follow(edge)}
            onPointerUp={release}
            onPointerCancel={release}
            onLostPointerCapture={release}
            onKeyDown={nudge(edge)}
            className={cn(
              'num -translate-y-1/2 pointer-events-auto absolute top-(--top) right-1 flex h-5 cursor-ns-resize touch-none items-center gap-1.5 rounded-full bg-range pr-2 pl-1.5 font-semibold text-caps text-on-range outline-none transition duration-150 ease-ui hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring',
              held === edge && 'brightness-110',
            )}
            style={{ '--top': `${y}px` } as CSSProperties}
          >
            <span aria-hidden className="flex flex-col gap-px">
              <i className="block h-px w-2 bg-ink/60" />
              <i className="block h-px w-2 bg-ink/60" />
            </span>
            {edge === 'low' ? 'Min' : 'Max'} {label(range[edge])}
          </button>
        );
      })}
    </div>
  );
}
