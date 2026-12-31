'use client';

import type { Candle, CandleInterval, PoolPathIdentity } from '@invictus/schemas';
import type { DataProvider, IndicatorHandle, OHLCV, PriceAxisTickContext, Vela } from '@luxalgo/vela';
import type { VelaWorkspace } from '@luxalgo/vela/workspace';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { queryKeys } from '@/api';
import { cn } from '@/lib/cn';
import { formatChartPrice } from '@/lib/format';
import { usePreferences } from '@/providers/preferences';
import { candlesOf } from '../hooks/use-pool';
import { type ChartHistory, historyOf } from '../model/coverage';
import type { PriceRange } from '../model/deposit';
import { poolKeyOf } from '../model/listed';
import { ChartMarks, type OrderMark, type PositionMark } from './chart-marks';
import { RangeBand, type Scale, scaleFrom } from './range-band';
import { RANGE_SCALE, rangeScale, scaleInputs } from './range-scale';

/**
 * Our intervals as the chart library names its timeframes. Seconds are read by the library through the repository's
 * patch (`patches/@luxalgo__vela@0.8.3.patch`): unpatched, `1S` would be read as an hour.
 */
const TIMEFRAME: Record<CandleInterval, string> = {
  '1s': '1S',
  '5s': '5S',
  '15s': '15S',
  '30s': '30S',
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '1d': '1D',
};
const INTERVAL_OF = Object.fromEntries(Object.entries(TIMEFRAME).map(([interval, tf]) => [tf, interval])) as Record<
  string,
  CandleInterval
>;

/**
 * A traded candle as a bar of the chart, or null for a bucket with no trades or no data: a gap stays a gap and is
 * never drawn as a flat candle (DESIGN.md 8). Prices become floating-point numbers here, where the library takes them.
 */
const barOf = (candle: Candle): OHLCV | null =>
  candle.kind === 'traded'
    ? {
        time: candle.time * 1000,
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close),
        volume: candle.volumeUsd === null ? 0 : Number(candle.volumeUsd),
      }
    : null;
const barsOf = (candles: readonly Candle[]) => candles.flatMap((candle) => barOf(candle) ?? []);

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The chart's colours, read from the theme on the page: its panel, its text and lines, and its up and down. */
const chartTheme = (fontFamily: string) => ({
  background: token('--color-panel'),
  textColor: token('--color-fg-soft') || '#9ba1a6',
  gridColor: token('--color-line-soft') || 'rgba(255,255,255,0.05)',
  borderColor: token('--color-line') || 'rgba(255,255,255,0.08)',
  upColor: token('--color-pos'),
  downColor: token('--color-neg'),
  fontFamily,
});

/** What the chart has to show: still reading, what the candles it read say, or a read that failed. */
export type ChartState = { kind: 'loading' } | ChartHistory | { kind: 'failed'; error: unknown };

type PriceChartProps = {
  identity: PoolPathIdentity;
  /** The intervals this pool offers, in the order of the timeframe menu. */
  intervals: readonly CandleInterval[];
  interval: CandleInterval;
  /** Told when the user picks another timeframe in the chart, so the live subscription follows it. */
  onInterval: (interval: CandleInterval) => void;
  /** The forming candle of the live state, and the interval it is of. */
  live: { candle: Candle; interval: CandleInterval } | null;
  onState: (state: ChartState) => void;
  /** The pair, as the chart's status line names it: `DRADR/WETH`. */
  pair: string;
  /** The pool price, for the number of places the chart writes prices to. */
  price: string | null;
  /** The range being chosen in the deposit card, drawn as a band with a handle at each end; null for none or full. */
  range: PriceRange | null;
  /** Told the edge a handle was dragged to. */
  onEdge: (edge: 'low' | 'high', price: number) => void;
  /** The ranges of the user's open positions in this pool, each a band of its own colour over the candles. */
  positions: readonly PositionMark[];
  /** The quote token's price in US dollars, for the chart in USD; null when it is not known (no USD toggle). */
  quoteUsd: number | null;
  /** The user's open limit orders in this pool, each a line at the price it fills at with its amount at the right. */
  orders: readonly OrderMark[];
};

declare global {
  /** Read by the patched chart library (`patches/@luxalgo__vela@0.8.3.patch`) for every price it writes. */
  var __velaPriceLabel: ((value: number) => string | null) | undefined;
}
/**
 * A price under 0.001 with its run of zeros counted in subscript (0.0₅1051), in the status line's open, high, low and
 * close, the price labels and the axis alike; any other price as the library writes it.
 */
globalThis.__velaPriceLabel = (value) => (value !== 0 && Math.abs(value) < 0.001 ? formatChartPrice(value) : null);

/** The chart's own buttons on its top bar: prices in USD or the quote token, its settings, and full screen. */
const UNIT_ACTION = 'invictus-unit';
const SETTINGS_ACTION = 'invictus-settings';
const SCREEN_ACTION = 'invictus-fullscreen';
const ICONS = {
  // The indicators button reads as a function: an italic "fx".
  indicators:
    '<text x="8" y="12" text-anchor="middle" font-family="Georgia, \'Times New Roman\', serif" font-style="italic" font-size="12" fill="currentColor" stroke="none">fx</text>',
  // Two arrows turning round a dollar sign: the prices swapped between the quote token and US dollars.
  unit: '<path d="M13.2 6.2A5.4 5.4 0 0 0 3.4 4.4"/><path d="M3.1 1.9v2.7h2.7"/><path d="M2.8 9.8a5.4 5.4 0 0 0 9.8 1.8"/><path d="M12.9 14.1v-2.7h-2.7"/><path d="M9.2 6.4c-.3-.5-.8-.7-1.3-.7-.7 0-1.3.4-1.3 1 0 1.4 2.7.7 2.7 2.1 0 .6-.6 1-1.4 1-.6 0-1.1-.3-1.4-.7M7.9 5v.7M7.9 9.8v.7"/>',
  expand: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>',
  shrink: '<path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/>',
};
const iconOf = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
/** The chart's symbol: the pair, or the base token in US dollars, which the provider asks for in `usd`. */
const symbolOf = (pair: string, usd: boolean) => {
  const name = usd ? `${pair.split('/')[0]}/USD` : pair;
  return `invictus:${name.replace(/[^A-Za-z0-9/._-]/g, '')}`;
};

/** The indicator type is registered once per page, before the first chart uses it. */
let registered = false;

/**
 * The smallest step the chart writes a price in: five significant digits of the price, so a price of 0.000001051
 * reads as such and not as 0.000001.
 */
const tickOf = (price: string | null) => {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return 0.0001;
  return 10 ** (Math.floor(Math.log10(value)) - 4);
};

/**
 * The candles of one pool in the workspace of `@luxalgo/vela`: its own bar of timeframes,
 * chart styles, indicators, undo and a screenshot, its drawing tools at the left, and its status line with the open,
 * high, low, close and volume. It is fed by a provider of our own: the history from our API through the query cache,
 * older pages as it scrolls back, and the forming candle from the live state, so it moves with every swap. The
 * library's own data, live ticks and symbol search are never used (they make up prices). Loaded in the browser only.
 */
export function PriceChart({
  identity,
  intervals,
  interval,
  onInterval,
  live,
  onState,
  pair,
  price,
  range,
  onEdge,
  positions,
  quoteUsd,
  orders,
}: PriceChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  // Prices in US dollars: the candles are asked for in USD, and what the page draws over them (the
  // range, the positions, the forming candle) is turned at the quote token's dollar price.
  const [usd, setUsd] = useState(false);
  const [full, setFull] = useState(false);
  const rate = usd && quoteUsd !== null && quoteUsd > 0 ? quoteUsd : 1;
  const rated = useRef(rate);
  rated.current = rate;
  const workspaceRef = useRef<VelaWorkspace | null>(null);
  // A theme picked in the settings repaints the chart in its colours, keeping what is drawn on it.
  const { theme } = usePreferences();
  useEffect(() => {
    if (!theme) return;
    // The page takes the theme's mark first; its colours are read on the next frame.
    const frame = requestAnimationFrame(() => {
      const workspace = workspaceRef.current;
      if (workspace && host.current) workspace.setTheme(chartTheme(getComputedStyle(host.current).fontFamily));
    });
    return () => cancelAnimationFrame(frame);
  }, [theme]);
  const client = useQueryClient();
  // The chart's live bar: the timeframe it asked for and where its bars go.
  const stream = useRef<{ timeframe: string; push: (bar: OHLCV) => void } | null>(null);
  // What the page was last told, so the first live bar changes only a state that says there is no bar.
  const told = useRef<ChartState>({ kind: 'loading' });
  const formed = useRef<PriceChartProps['live']>(null);
  const session = useRef<'regular' | 'extended'>('regular');
  const report = useRef(onState);
  report.current = (state) => {
    told.current = state;
    onState(state);
  };
  const choose = useRef(onInterval);
  choose.current = onInterval;
  const first = useRef(interval);
  const offered = intervals.join(',');
  const poolKey = poolKeyOf(identity);
  const named = useRef({ pair, tick: tickOf(price), quote: pair.split('/')[1] ?? 'quote', quoteUsd });
  named.current.quoteUsd = quoteUsd;
  // The chart of the workspace once it is made, for the drawings of the range and the positions.
  const [chart, setChart] = useState<Vela | null>(null);
  // The indicator that keeps the range in the chart's autoscale, so its lines can be reached and dragged.
  const scale = useRef<IndicatorHandle | null>(null);
  // Where the price pane maps prices, as the chart last drew its axis, for the band of the range over it.
  const [scaleOf, setScaleOf] = useState<Scale | null>(null);
  const [dragging, setDragging] = useState(false);
  const usdRef = useRef(false);
  const actions = useRef<((state: { usd: boolean; full: boolean }) => void) | null>(null);

  // The workspace is made once per pool; a timeframe picked in it is told to the page, never a reason to rebuild it.
  // `identity` is named by `poolKey` and the intervals by `offered`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: poolKey is the primitive identity; recreating its object must not recreate the chart.
  useEffect(() => {
    let workspace: VelaWorkspace | null = null;
    let disposed = false;
    // The candles asked for last: an answer for another timeframe or unit says nothing about the chart on screen.
    let wanted = '';
    formed.current = null;
    report.current({ kind: 'loading' });
    void (async () => {
      try {
        const [{ VelaWorkspace: Workspace }, { registerNativeIndicator, registerWidgetAction }, { registerIcon }] =
          await Promise.all([import('@luxalgo/vela/workspace'), import('@luxalgo/vela'), import('@luxalgo/vela/ui')]);
        registerIcon('indicators', iconOf(ICONS.indicators));
        registerIcon(`${UNIT_ACTION}`, iconOf(ICONS.unit));
        registerIcon(`${SCREEN_ACTION}-expand`, iconOf(ICONS.expand));
        registerIcon(`${SCREEN_ACTION}-shrink`, iconOf(ICONS.shrink));
        actions.current = (state) => {
          if (named.current.quoteUsd !== null)
            registerWidgetAction({
              id: UNIT_ACTION,
              target: 'topbar',
              // The unit the prices are in, as text beside the icon; a click swaps it.
              label: state.usd ? 'USD' : named.current.quote,
              icon: UNIT_ACTION,
              align: 'left',
              run: (context) => {
                const next = !usdRef.current;
                usdRef.current = next;
                setUsd(next);
                context.setSymbol(symbolOf(named.current.pair, next));
              },
            });
          registerWidgetAction({
            id: SETTINGS_ACTION,
            target: 'topbar',
            label: 'Chart settings',
            icon: 'gear',
            iconOnly: true,
            run: () => workspaceRef.current?.chart.renderer.openSettings(),
          });
          registerWidgetAction({
            id: SCREEN_ACTION,
            target: 'topbar',
            label: state.full ? 'Exit full screen' : 'Full screen',
            icon: state.full ? `${SCREEN_ACTION}-shrink` : `${SCREEN_ACTION}-expand`,
            iconOnly: true,
            run: () => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void frame.current?.requestFullscreen();
            },
          });
          workspaceRef.current?.refreshActions();
        };
        actions.current({ usd: usdRef.current, full: Boolean(document.fullscreenElement) });
        if (!registered) {
          registerNativeIndicator(rangeScale);
          registered = true;
        }
        const element = host.current;
        if (disposed || !element) return;
        const provider: DataProvider = {
          getBars: async (ticker, timeframe, range) => {
            const asked = INTERVAL_OF[timeframe] ?? first.current;
            const unit = ticker.endsWith('/USD') ? 'usd' : 'quote';
            choose.current(asked);
            const key = `${asked}/${unit}`;
            if (key !== wanted && told.current.kind !== 'ready') report.current({ kind: 'loading' });
            wanted = key;
            const tell = (state: ChartState) => {
              if (!disposed && wanted === key) report.current(state);
            };
            // The newest page first; a range that ends before it asks for the page before that.
            const newest = await client
              .fetchQuery(candlesOf(identity, asked, undefined, unit))
              .catch((cause: unknown) => {
                tell({ kind: 'failed', error: cause });
                throw cause;
              });
            const oldest = newest.items[0]?.time;
            const older = range.to !== undefined && oldest !== undefined && range.to / 1000 < oldest;
            const page = older
              ? await client.fetchQuery(candlesOf(identity, asked, Math.floor((range.to ?? 0) / 1000), unit))
              : newest;
            if (!older) tell(historyOf(page));
            return barsOf(page.items);
          },
          getSymbolInfo: async (ticker) => {
            const inUsd = ticker.endsWith('/USD');
            return {
              ticker,
              description: inUsd ? ticker : named.current.pair,
              mintick: named.current.tick * (inUsd ? (named.current.quoteUsd ?? 1) : 1),
            };
          },
          subscribe: (_ticker, timeframe, onBar) => {
            stream.current = { timeframe, push: onBar };
            return () => {
              if (stream.current?.push === onBar) stream.current = null;
            };
          },
        };
        workspace = new Workspace(element, {
          layout: false,
          symbol: symbolOf(named.current.pair, usdRef.current),
          timeframe: TIMEFRAME[first.current],
          timeframes: offered.split(',').map((item) => TIMEFRAME[item as CandleInterval]),
          live: true,
          providers: { invictus: () => provider },
          theme: chartTheme(getComputedStyle(element).fontFamily),
          upColor: token('--color-pos'),
          downColor: token('--color-neg'),
          volume: true,
          currentPriceLine: true,
          drawingToolbar: true,
          statusline: true,
          // No symbol search (one pool per page), no layouts of several charts, no alerts of the library.
          // Prices in USD or the quote token beside the indicators, and the chart's settings beside the screenshot, are
          // ours. No undo and redo. No bottom bar: its range chips
          // and clock are not wanted.
          topbar: {
            left: ['timeframes', 'style', 'indicators', UNIT_ACTION],
            right: ['screenshot', SCREEN_ACTION, SETTINGS_ACTION],
          },
          bottombar: false,
          watermark: false,
          persist: false,
          autofocus: false,
          animations: { liveBar: true },
          // Called when a pane's range, size or mode changes: the price pane's mapping is kept for the band of the
          // range, and the axis keeps the library's own ticks, with a long run of zeros counted in subscript.
          priceAxis: {
            ticks: (context: PriceAxisTickContext) => {
              if (context.pane.kind !== 'price') return null;
              setScaleOf((current) => scaleFrom(context, current));
              if (context.mode !== 'price' || Math.max(Math.abs(context.min), Math.abs(context.max)) >= 0.001)
                return null;
              return context.defaults.map((tick) => ({ ...tick, label: formatChartPrice(tick.price) }));
            },
          },
        });
        workspaceRef.current = workspace;
        // The status line names the pair, the timeframe and the venue (Invictus) before the open, high, low and close
        // (shown again).
        const prefs = workspace.active.statusPrefs();
        workspace.active.applyStatusPrefs({
          ...prefs,
          parts: { logo: false, name: true, market: false, ohlc: true, change: false },
        });
        scale.current = workspace.chart.addNativeIndicator(RANGE_SCALE, { inputs: scaleInputs([]) });
        setChart(workspace.chart);
      } catch (cause) {
        if (!disposed) report.current({ kind: 'failed', error: cause });
      }
    })();
    return () => {
      disposed = true;
      stream.current = null;
      setChart(null);
      setScaleOf(null);
      scale.current = null;
      workspaceRef.current = null;
      workspace?.destroy();
    };
  }, [client, poolKey, offered]);

  // The full-screen button follows the page's full screen, however it was left (the button, or Escape).
  useEffect(() => {
    const changed = () => {
      const next = document.fullscreenElement === frame.current && frame.current !== null;
      setFull(next);
      actions.current?.({ usd: usdRef.current, full: next });
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  useEffect(() => {
    actions.current?.({ usd, full: Boolean(document.fullscreenElement) });
  }, [usd]);

  // While a handle is held the scale stays as it was, so the price under the pointer does not slide away with it.
  const held = positions.flatMap((item) => [item.low, item.high]);
  const heldLow = held.length ? Math.min(...held) : 0;
  const heldHigh = held.length ? Math.max(...held) : 0;
  useEffect(() => {
    if (chart && !dragging)
      scale.current?.setInputs(
        scaleInputs([range ? range.low * rate : 0, range ? range.high * rate : 0, heldLow * rate, heldHigh * rate]),
      );
  }, [chart, range, dragging, rate, heldLow, heldHigh]);

  // The indicators listed under the status line fold away with the arrow under them. The list is
  // the library's own, so the arrow follows its foot as indicators are added or removed.
  const [legendOpen, setLegendOpen] = useState(true);
  const [legendFoot, setLegendFoot] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    const root = host.current;
    if (!chart || !root) return;
    let legend: HTMLElement | null = null;
    const place = () => {
      // On a narrow chart the library folds the list itself, with a button of its own: that one is used there.
      const folded = legend?.querySelector<HTMLElement>('.vela-ind-fold');
      if (!legend?.querySelector(':scope > div') || (folded && folded.offsetParent !== null))
        return setLegendFoot(null);
      const box = legend.getBoundingClientRect();
      const base = root.getBoundingClientRect();
      const top = Math.round(box.bottom - base.top);
      const left = Math.round(box.left - base.left);
      setLegendFoot((current) => (current?.top === top && current.left === left ? current : { top, left }));
    };
    const sizes = new ResizeObserver(place);
    const find = () => {
      const next = root.querySelector<HTMLElement>('[data-vela-pane="price"]');
      if (next !== legend) {
        sizes.disconnect();
        legend = next;
        if (legend) sizes.observe(legend);
      }
      place();
    };
    const changes = new MutationObserver(find);
    changes.observe(root, { childList: true, subtree: true });
    find();
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, [chart]);

  // A forming candle whose trades were all withdrawn: the chart keeps every bar it was given, so it reads them again.
  // Its session stands for nothing here; a change of it alone reads the bars in place, keeping the view and drawings.
  useEffect(() => {
    if (!live) return;
    const before = formed.current;
    formed.current = live;
    if (before?.interval !== live.interval || before.candle.time !== live.candle.time) return;
    if (before.candle.kind !== 'traded' || live.candle.kind === 'traded') return;
    client.removeQueries({ queryKey: queryKeys.candles(poolKey, live.interval) });
    session.current = session.current === 'regular' ? 'extended' : 'regular';
    void chart?.setMarket({ session: session.current });
  }, [live, chart, client, poolKey]);

  // The forming candle reaches the chart while it is of the timeframe on screen; a bucket without trades adds nothing.
  useEffect(() => {
    const bar = live ? barOf(live.candle) : null;
    const by = rated.current;
    if (bar && live && stream.current?.timeframe === TIMEFRAME[live.interval]) {
      stream.current.push({
        ...bar,
        open: bar.open * by,
        high: bar.high * by,
        low: bar.low * by,
        close: bar.close * by,
      });
      // One live bar says nothing of the history before it: a failed read keeps its retry, an unknown one its message.
      const state = told.current;
      if (state.kind === 'quiet') report.current({ kind: 'ready' });
      else if (state.kind === 'unknown' && !state.bar) report.current({ ...state, bar: true });
    }
  }, [live]);

  return (
    <div
      ref={frame}
      data-legend-shut={legendOpen ? undefined : ''}
      className={cn('relative min-h-0 flex-1', full && 'bg-panel')}
    >
      <div ref={host} className="absolute inset-0" />
      {legendFoot ? (
        <button
          type="button"
          aria-label={legendOpen ? 'Hide the indicators' : 'Show the indicators'}
          aria-expanded={legendOpen}
          onClick={() => setLegendOpen((open) => !open)}
          className="absolute top-(--top) left-(--left) z-10 flex h-5 w-6 items-center justify-center rounded-tag text-fg-dim transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white"
          style={{ '--top': `${legendFoot.top + 2}px`, '--left': `${legendFoot.left}px` } as CSSProperties}
        >
          {legendOpen ? (
            <ChevronUp aria-hidden className="size-3.5" />
          ) : (
            <ChevronDown aria-hidden className="size-3.5" />
          )}
        </button>
      ) : null}
      {chart && scaleOf ? (
        <ChartMarks
          host={host}
          scale={scaleOf}
          positions={
            rate === 1
              ? positions
              : positions.map((item) => ({ ...item, low: item.low * rate, high: item.high * rate }))
          }
          orders={rate === 1 ? orders : orders.map((item) => ({ ...item, price: item.price * rate }))}
        />
      ) : null}
      {chart && range && scaleOf ? (
        <RangeBand
          host={host}
          scale={scaleOf}
          range={rate === 1 ? range : { low: range.low * rate, high: range.high * rate }}
          onEdge={(edge, at) => onEdge(edge, at / rate)}
          onDragging={setDragging}
        />
      ) : null}
    </div>
  );
}
