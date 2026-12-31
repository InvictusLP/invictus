'use client';

import type { CandleInterval, PoolDetail, PoolPathIdentity } from '@invictus/schemas';
import { useState } from 'react';
import { ContentSkeleton } from '@/components/states/content-skeleton.tsx';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { exactValue, hasValue } from '@/lib/measured';
import { rangeText } from '../model/coverage';
import type { PriceRange } from '../model/deposit';
import { isTrade, lastTradeOf, type PoolLive } from '../model/live';
import type { OrderMark, PositionMark } from './chart-marks';
import { LastTrade } from './last-trade';
import { type ChartState, PriceChart } from './price-chart';

type ChartPanelProps = {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  interval: CandleInterval;
  onInterval: (interval: CandleInterval) => void;
  live: PoolLive | null;
  range: PriceRange | null;
  onEdge: (edge: 'low' | 'high', price: number) => void;
  positions: readonly PositionMark[];
  orders: readonly OrderMark[];
};

/**
 * The middle card of the workstation: the price as candles, the chart's own bar of timeframes and tools on top
 * (no Price and Depth tabs, no depth chart; the deposit card draws the liquidity). The range being
 * chosen and the user's positions are drawings of the chart. Every state is a real one: loading, a covered range with no
 * trades, a history that is not known, a pool with no liquidity, and a failure with a way to try again. A chart without
 * a bar still shows the pool's latest swap, which is read apart from the candles.
 */
export function ChartPanel({
  identity,
  detail,
  interval,
  onInterval,
  live,
  range,
  onEdge,
  positions,
  orders,
}: ChartPanelProps) {
  const [state, setState] = useState<ChartState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const { pool } = detail;
  const trade = lastTradeOf(live);
  const last =
    live && trade ? (
      <LastTrade up={state.kind === 'failed'} identity={identity} live={live} trade={trade} pool={pool} />
    ) : null;
  const unknown = state.kind === 'unknown' && state.usd ? 'USD history unavailable' : 'History unavailable';
  // A swap inside the range says that its candles are behind: the range is not quiet.
  const quiet =
    state.kind === 'quiet' &&
    !live?.swaps.some((swap) => isTrade(swap) && swap.time >= state.from && swap.time < state.until);

  const [from, until] = state.kind === 'quiet' ? rangeText(state.from, state.until) : [];

  if (detail.liquidity === 'none')
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <EmptyState>No liquidity, no price</EmptyState>
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PriceChart
        key={attempt}
        identity={identity}
        intervals={detail.intervals}
        pair={`${pool.base.symbol}/${pool.quote.symbol}`}
        price={exactValue(detail.poolPrice)}
        interval={interval}
        onInterval={onInterval}
        live={live ? { candle: live.candle, interval: live.interval } : null}
        range={range}
        onEdge={onEdge}
        positions={positions}
        orders={orders}
        quoteUsd={hasValue(detail.quotePriceUsd) ? Number(detail.quotePriceUsd.value) : null}
        onState={setState}
      />
      {state.kind === 'loading' ? (
        <div aria-busy="true" className="absolute inset-0 flex flex-col bg-panel">
          <span role="status" className="sr-only">
            Loading the chart
          </span>
          <ContentSkeleton variant="chart" label="Loading the price chart" />
        </div>
      ) : state.kind === 'failed' ? (
        <div className="absolute inset-0 z-20 flex flex-col items-center overflow-y-auto bg-panel max-md:[&>[role=alert]]:gap-3 max-md:[&>[role=alert]]:py-2">
          <ErrorState
            title="The chart could not be loaded"
            error={state.error}
            onRetry={() => setAttempt((n) => n + 1)}
          />
          {last}
        </div>
      ) : state.kind === 'unknown' && state.bar ? (
        <p className="pointer-events-none absolute inset-x-0 bottom-12 text-center text-fg-soft text-meta">{unknown}</p>
      ) : state.kind !== 'ready' ? (
        <div className="pointer-events-none absolute inset-0 flex">
          <EmptyState action={last}>
            {state.kind === 'quiet' && quiet ? (
              <>
                No trades {/* A range too long for one line breaks between its bounds, never inside a date. */}
                <span className="num block text-fg-dim text-meta">
                  <span className="whitespace-nowrap">{from} –</span> <span className="whitespace-nowrap">{until}</span>
                </span>
              </>
            ) : (
              unknown
            )}
          </EmptyState>
        </div>
      ) : null}
    </div>
  );
}
