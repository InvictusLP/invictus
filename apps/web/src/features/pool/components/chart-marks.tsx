'use client';

import type { CSSProperties, RefObject } from 'react';
import { cn } from '@/lib/cn';
import { along, type Scale, usePaneFrame } from './range-band';

/** One open position of the user in this pool: its range, in the prices the chart is drawn in. */
export type PositionMark = { id: string; low: number; high: number; inRange: boolean };
/** One open limit order of the user in this pool: where it fills, and what it pays or sells, as text. */
export type OrderMark = { id: string; price: number; side: 'buy' | 'sell'; amount: string | null };

/**
 * A colour of its own for each position in range, in the order they are listed, none of them the
 * green of the range being chosen, the red of a position out of range, or the colours of the orders. Written out
 * whole, so the classes are found when the styles are built.
 */
const TONES = [
  { band: 'border-mark-1/70 bg-mark-1/8', text: 'text-mark-1' },
  { band: 'border-mark-2/70 bg-mark-2/8', text: 'text-mark-2' },
  { band: 'border-mark-3/70 bg-mark-3/8', text: 'text-mark-3' },
  { band: 'border-mark-4/70 bg-mark-4/8', text: 'text-mark-4' },
  { band: 'border-mark-5/70 bg-mark-5/8', text: 'text-mark-5' },
  { band: 'border-mark-6/70 bg-mark-6/8', text: 'text-mark-6' },
] as const;
/** A position out of range is drawn in red whatever its turn, so it is the one that is seen. */
const OUT = { band: 'border-neg/80 bg-neg/12', text: 'text-neg' } as const;

/** The least room kept between a mark and the pane's top and bottom when its price is off screen. */
const EDGE = 10;

/**
 * The user's open positions and limit orders over the candles: part of the page, not drawings of
 * the chart, so they cannot be selected, moved or deleted with the user's own drawings. A position is a band over its
 * range in a colour of its own, or in red while it is out of range, named at its top left; an order is a dashed line
 * in sky blue (buy) or amber (sell) at the price it fills at, with a label
 * beside the price axis, clear of the current price, that says the side and the amount. Like the range band, they follow
 * the price axis the chart last drew and take no pointer.
 */
export function ChartMarks({
  host,
  scale,
  positions,
  orders,
}: {
  host: RefObject<HTMLDivElement | null>;
  scale: Scale;
  positions: readonly PositionMark[];
  orders: readonly OrderMark[];
}) {
  const frame = usePaneFrame(host);
  if (!frame || (positions.length === 0 && orders.length === 0)) return null;
  const map = along(scale);
  const clamp = (y: number) => Math.max(EDGE, Math.min(scale.height - EDGE, y));

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-(--top) left-(--left) z-10 h-(--height) w-(--width) overflow-hidden"
      style={
        {
          '--left': `${frame.left}px`,
          '--top': `${frame.top}px`,
          '--width': `${frame.width}px`,
          '--height': `${scale.height}px`,
        } as CSSProperties
      }
    >
      {positions.map((position, index) => {
        const tone = position.inRange ? (TONES[index % TONES.length] ?? TONES[0]) : OUT;
        const top = clamp(map.y(position.high));
        const bottom = clamp(map.y(position.low));
        return (
          <div
            key={position.id}
            className={cn('absolute inset-x-0 top-(--top) h-(--height) border-y border-dashed', tone.band)}
            style={{ '--top': `${top}px`, '--height': `${Math.max(1, bottom - top)}px` } as CSSProperties}
          >
            {/* On a phone the chart is narrow: the label is the position's number alone. */}
            <span className={cn('absolute top-1 left-2 font-medium text-caps max-md:left-10', tone.text)}>
              <span className="md:hidden">P{index + 1}</span>
              <span className="max-md:hidden">
                Position {index + 1}
                {position.inRange ? null : ' · Out of range'}
              </span>
            </span>
          </div>
        );
      })}
      {orders.map((order) => {
        const y = map.y(order.price);
        if (y < 0 || y > scale.height) return null;
        const buy = order.side === 'buy';
        return (
          <div key={order.id} className="absolute inset-x-0 top-(--top)" style={{ '--top': `${y}px` } as CSSProperties}>
            <div className={cn('border-t border-dashed', buy ? 'border-order-buy/80' : 'border-order-sell/80')} />
            <span
              className={cn(
                'num -translate-y-1/2 absolute top-(--offset) right-19 flex h-5 items-center whitespace-nowrap rounded-full px-2 font-semibold text-caps',
                buy ? 'bg-order-buy text-ink' : 'bg-order-sell text-ink',
              )}
              style={{ '--offset': `${clamp(y) - y}px` } as CSSProperties}
            >
              {buy ? 'Buy' : 'Sell'}
              {/* The amount only where the chart has room for it: not on a phone. */}
              {order.amount ? <span className="max-md:hidden">&nbsp;{order.amount}</span> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}
