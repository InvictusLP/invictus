'use client';

import { useState } from 'react';
import { ContentSkeleton } from '@/components/states/content-skeleton.tsx';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import type { CandleInterval, PoolDetail, PoolPathIdentity } from '@/internal/schemas/public';
import type { PriceRange } from '../model/deposit';
import type { PoolLive } from '../model/live';
import type { OrderMark, PositionMark } from './chart-marks';
import { PriceChart } from './price-chart';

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
 * The middle card of the workstation (D59): the price as candles, the chart's own bar of timeframes and tools on top
 * (owner, 2026-10-15: no Price and Depth tabs, no depth chart; the deposit card draws the liquidity). The range being
 * chosen and the user's positions are drawings of the chart. Every state is a real one: loading, no trades yet, a pool
 * with no liquidity, and a failure with a way to try again.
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
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'failed'>('loading');
  const [failure, setFailure] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const { pool } = detail;

  if (detail.liquidity === 'none')
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <EmptyState>This pool holds no liquidity, so it has no price to chart.</EmptyState>
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PriceChart
        key={attempt}
        identity={identity}
        intervals={detail.intervals}
        pair={`${pool.base.symbol}/${pool.quote.symbol}`}
        price={detail.poolPrice.status === 'ok' ? detail.poolPrice.value : null}
        interval={interval}
        onInterval={onInterval}
        live={live ? { candle: live.candle, interval: live.interval } : null}
        range={range}
        onEdge={onEdge}
        positions={positions}
        orders={orders}
        quoteUsd={
          detail.quotePriceUsd.status === 'ok' || detail.quotePriceUsd.status === 'stale'
            ? Number(detail.quotePriceUsd.value)
            : null
        }
        onState={(next, error) => {
          setState(next);
          setFailure(error ?? null);
        }}
      />
      {state === 'loading' ? (
        <div aria-busy="true" className="absolute inset-0 flex flex-col bg-panel">
          <span role="status" className="sr-only">
            Loading the chart
          </span>
          <ContentSkeleton variant="chart" label="Loading the price chart" />
        </div>
      ) : state === 'empty' ? (
        <div className="absolute inset-0 flex">
          <EmptyState>No trades in this pool at the {interval} interval yet.</EmptyState>
        </div>
      ) : state === 'failed' ? (
        <div className="absolute inset-0 flex bg-panel">
          <ErrorState title="The chart could not be loaded" error={failure} onRetry={() => setAttempt((n) => n + 1)} />
        </div>
      ) : null}
    </div>
  );
}
