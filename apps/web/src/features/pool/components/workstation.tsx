'use client';

import { ChartCandlestick, Layers } from 'lucide-react';
import { parseAsInteger, parseAsStringLiteral, useQueryState } from 'nuqs';
import { useCallback, useMemo, useState } from 'react';
import { Group, Panel as ResizablePanel, useDefaultLayout } from 'react-resizable-panels';
import { ApiError } from '@/api';
import { ContentSkeleton } from '@/components/states/content-skeleton.tsx';
import { ErrorState } from '@/components/states/error-state';
import { NotFoundScreen } from '@/components/states/not-found-screen';
import { ResizeHandle } from '@/components/ui/resize-handle';
import {
  paneLayoutStorage,
  useWorkstationPanes,
  WorkstationPane,
  WorkstationPaneToggle,
} from '@/components/ui/workstation-pane.tsx';
import { useOperationList } from '@/features/actions';
import { applyOutcomes, type Outcome, usePositions } from '@/features/positions';
import { useMediaQuery, useRememberedQuery } from '@/hooks';
import { FINAL_STATUSES } from '@/internal/schemas/private';
import { CANDLE_INTERVALS, type PoolDetail, type PoolPathIdentity, poolPathSchema } from '@/internal/schemas/public';
import { chainFromRoute } from '@/lib/chain-routes.ts';
import { formatTokenAmount, shortAddress } from '@/lib/format';
import { usePreferences } from '@/providers/preferences';
import { useDepth, usePoolDetail, usePoolLive } from '../hooks/use-pool';
import { moveEdge } from '../model/deposit';
import { poolKeyOf } from '../model/listed';
import { ActivityPanel } from './activity-panel';
import { ChartPanel } from './chart-panel';
import { MobileWorkstation } from './mobile-workstation.tsx';
import { marketOf } from './pool-history';
import { PoolPanel } from './pool-panel';
import { TradeCard } from './trade-card';
import { gridOf, type RangeDraft } from './trade-panel';

const PANE_LABELS = ['Pool', 'Chart', 'Activities', 'Trade'] as const;

function Placeholder() {
  return (
    <main aria-busy="true" className="flex min-h-0 flex-1 flex-col">
      <ContentSkeleton variant="workstation" label="Loading the pool workstation" />
    </main>
  );
}

// The interval of the chart is kept as well as linked, so the next pool opens on it (`useRememberedQuery`).
const INTERVAL = parseAsStringLiteral(CANDLE_INTERVALS);

function Loaded({ identity, detail }: { identity: PoolPathIdentity; detail: PoolDetail }) {
  const [interval, setInterval] = useRememberedQuery('interval', INTERVAL, '15m');
  const [zap] = useQueryState('zap', parseAsInteger);
  const shown = detail.intervals.includes(interval) ? interval : (detail.intervals[0] ?? '15m');
  const live = usePoolLive(identity, shown);
  const wide = useMediaQuery('(width >= 1024px)');
  const roomy = useMediaQuery('(width >= 1280px)');
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const onOutcome = useCallback((outcome: Outcome) => setOutcomes((before) => [...before, outcome]), []);
  const base = detail.pool.base.symbol;
  const panes = useWorkstationPanes(PANE_LABELS, [], 'workstation');
  // The columns and the split of chart and activities are kept, so the user sets them once (owner, 2026-10-24).
  const columns = useDefaultLayout({ id: 'workstation-columns', storage: paneLayoutStorage });
  const rows = useDefaultLayout({ id: 'workstation-rows', storage: paneLayoutStorage });
  const [poolPane, chartPane, activitiesPane, tradePane] = panes;
  const { live: polling } = usePreferences();
  // The range of the deposit, held here so the deposit card and the chart's lines show and move the same one.
  const [range, setRange] = useState<RangeDraft>(null);
  const depth = useDepth(identity, live.state?.liquidityRevision ?? null);
  const livePrice = live.state?.price;
  const poolPrice =
    livePrice && (livePrice.status === 'ok' || livePrice.status === 'stale')
      ? Number(livePrice.value)
      : Number(depth.data?.price ?? Number.NaN);
  const onEdge = useCallback(
    (edge: 'low' | 'high', price: number) =>
      setRange((current) =>
        current && current !== 'full' && depth.data
          ? moveEdge(gridOf(depth.data, detail.pool.spacing), current, edge, price, poolPrice)
          : current,
      ),
    [depth.data, detail.pool.spacing, poolPrice],
  );
  // The user's positions in this pool, for the chart; a position over every price has no range to draw.
  // On mobile the position list owns the poll; this observer only feeds its answer to the chart.
  const owned = usePositions(polling, wide);
  const key = poolKeyOf(identity);
  const quotePrice = detail.quotePriceUsd.status === 'ok' ? Number(detail.quotePriceUsd.value) : null;
  const positions = useMemo(
    () =>
      applyOutcomes(owned.data?.positions ?? [], outcomes).flatMap((position) =>
        poolKeyOf(position.pool.identity) === key &&
        quotePrice !== null &&
        quotePrice > 0 &&
        position.rangeLow !== null &&
        position.rangeHigh !== null
          ? [
              {
                id: position.id,
                low: Number(position.rangeLow) / quotePrice,
                high: Number(position.rangeHigh) / quotePrice,
                inRange: position.state !== 'out-of-range',
              },
            ]
          : [],
      ),
    [owned.data, key, outcomes, quotePrice],
  );

  // The user's open limit orders in this pool, for the chart: each at the price it fills at, in the quote token. An
  // order set at a market cap fills when the price is that share of the market cap now.
  const orderList = useOperationList({ pool: key, kind: 'limit-order' });
  const priceUsd = detail.pool.priceUsd.status === 'ok' ? Number(detail.pool.priceUsd.value) : null;
  const marketCap = detail.pool.marketCapUsd.status === 'ok' ? Number(detail.pool.marketCapUsd.value) : null;
  const orders = useMemo(
    () =>
      (orderList.data?.items ?? []).flatMap((operation) => {
        const order = operation.detail?.order;
        if (!order || (FINAL_STATUSES as readonly string[]).includes(operation.status)) return [];
        const atUsd =
          order.target === 'price'
            ? Number(order.atUsd)
            : priceUsd !== null && marketCap !== null && marketCap > 0
              ? (Number(order.atUsd) / marketCap) * priceUsd
              : null;
        if (atUsd === null || quotePrice === null || quotePrice <= 0 || !(atUsd > 0)) return [];
        // What the order pays (a buy) or sells (a sell), for its label on the chart.
        const paid = operation.detail?.amounts[0];
        return [
          {
            id: operation.id,
            price: atUsd / quotePrice,
            side: order.side,
            amount: paid ? `${formatTokenAmount(paid.amount) ?? paid.amount} ${paid.symbol}` : null,
          },
        ];
      }),
    [orderList.data, priceUsd, marketCap, quotePrice],
  );

  const pool = (
    <PoolPanel
      identity={identity}
      detail={detail}
      live={live.state}
      status={live.status}
      onReconnect={live.reconnect}
    />
  );
  const chart = (
    <ChartPanel
      identity={identity}
      detail={detail}
      interval={shown}
      onInterval={(next) => void setInterval(next)}
      live={live.state}
      range={range && range !== 'full' ? range : null}
      onEdge={onEdge}
      positions={positions}
      orders={orders}
    />
  );
  const activity = (
    <ActivityPanel
      identity={identity}
      market={marketOf(detail, live.state)}
      outcomes={outcomes}
      onOutcome={onOutcome}
    />
  );
  const trade = (
    <TradeCard
      identity={identity}
      detail={detail}
      liquidityRevision={live.state?.liquidityRevision ?? null}
      zapAmount={zap !== null && zap > 0 ? zap : null}
      range={range}
      onRange={setRange}
    />
  );

  if (!wide)
    return (
      <MobileWorkstation
        identity={identity}
        detail={detail}
        chart={chart}
        status={live.status}
        onReconnect={live.reconnect}
        live={live.state}
        zapAmount={zap !== null && zap > 0 ? zap : null}
        range={range}
        onRange={setRange}
        outcomes={outcomes}
        onOutcome={onOutcome}
      />
    );

  if (!poolPane || !chartPane || !activitiesPane || !tradePane) return null;
  return (
    <main className="relative flex min-h-0 flex-1 flex-col p-4">
      <h1 className="sr-only">
        {base} / {detail.pool.quote.symbol}
      </h1>
      <Group
        orientation="horizontal"
        className="min-h-0 flex-1"
        defaultLayout={columns.defaultLayout}
        onLayoutChanged={columns.onLayoutChanged}
      >
        <WorkstationPane
          pane={poolPane}
          controlPlacement="top-36 right-3 size-6 translate-y-0"
          defaultSize={roomy ? '21' : '24'}
          minSize="16"
        >
          {pool}
        </WorkstationPane>
        {!poolPane.hidden ? <ResizeHandle quiet /> : null}
        <ResizablePanel
          id="workstation-middle"
          defaultSize={roomy ? '52' : '46'}
          minSize="32"
          className="relative flex min-w-0 flex-col"
        >
          <Group orientation="vertical" defaultLayout={rows.defaultLayout} onLayoutChanged={rows.onLayoutChanged}>
            <WorkstationPane
              pane={chartPane}
              controlPlacement="top-2 right-3 bottom-auto left-auto size-6 translate-x-0"
              collapseToward="up"
              defaultSize="64"
              minSize="24"
              minimizeDisabled={activitiesPane.hidden}
            >
              {chart}
            </WorkstationPane>
            {!chartPane.hidden && !activitiesPane.hidden ? <ResizeHandle across quiet /> : null}
            <WorkstationPane
              pane={activitiesPane}
              controlPlacement="top-3 right-3 left-auto size-6 translate-x-0"
              collapseToward="down"
              minSize="20"
              minimizeDisabled={chartPane.hidden}
            >
              {activity}
            </WorkstationPane>
          </Group>
          {chartPane.hidden ? (
            <WorkstationPaneToggle
              pane={chartPane}
              collapseToward="up"
              icon={ChartCandlestick}
              placement="top-3 right-3"
            />
          ) : null}
          {activitiesPane.hidden ? (
            <WorkstationPaneToggle
              pane={activitiesPane}
              collapseToward="down"
              icon={Layers}
              placement="top-2 right-3"
            />
          ) : null}
        </ResizablePanel>
        {!tradePane.hidden ? <ResizeHandle quiet /> : null}
        <WorkstationPane
          pane={tradePane}
          controlPlacement="top-3 right-3 left-auto size-6 translate-y-0"
          collapseToward="right"
          defaultSize={roomy ? '27' : '30'}
          minSize="22"
        >
          {trade}
        </WorkstationPane>
      </Group>
      {poolPane.hidden ? <WorkstationPaneToggle pane={poolPane} placement="top-6 left-0 w-4" /> : null}
      {tradePane.hidden ? (
        <WorkstationPaneToggle pane={tradePane} collapseToward="right" placement="top-6 right-0 w-4" />
      ) : null}
    </main>
  );
}

/**
 * The pool workstation (WP-44, WP-45, D59): one URL per pool, read from the five parts of its link. A link that is not
 * a pool identity, or a pool the API does not know, is "not found"; any other failure says what failed and offers
 * the step that helps.
 */
export function Workstation({ parts }: { parts: readonly string[] }) {
  const parsed = poolPathSchema.safeParse([chainFromRoute(parts[0] ?? ''), ...parts.slice(1)]);
  if (!parsed.success) return <NotFoundScreen />;
  return <WithPool identity={parsed.data} />;
}

function WithPool({ identity }: { identity: PoolPathIdentity }) {
  const detail = usePoolDetail(identity);
  if (detail.isPending) return <Placeholder />;
  if (detail.isError) {
    if (detail.error instanceof ApiError && detail.error.status === 404) return <NotFoundScreen />;
    return (
      <main className="flex flex-1 flex-col">
        <ErrorState title="The pool could not be loaded" error={detail.error} onRetry={() => void detail.refetch()} />
      </main>
    );
  }
  // The tab names the pair and the pool, as its address shortened (owner, 2026-10-23), so two pools of one pair and
  // two tabs of one token can be told apart.
  const { base, quote } = detail.data.pool;
  return (
    <>
      <title>{`${base.symbol}/${quote.symbol} · ${shortAddress(identity.poolKey.value)} | Invictus`}</title>
      <Loaded identity={identity} detail={detail.data} />
    </>
  );
}
