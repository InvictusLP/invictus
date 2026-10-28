'use client';

import { Minus, Plus } from 'lucide-react';
import { type CSSProperties, useState } from 'react';
import { PanelLabel } from '@/components/ui/panel';
import { Segmented } from '@/components/ui/segmented';
import { BIN_WARNING, type Depth } from '@/internal/schemas/public';
import { cn } from '@/lib/cn';
import { formatPrice } from '@/lib/format';
import {
  type BinShape,
  binEdge,
  binIndexOf,
  binsOf,
  type Grid,
  moveEdge,
  type PriceRange,
  percentOf,
  priceText,
  rangeBins,
  type Shaped,
  shareInRange,
  sideOf,
  stepEdge,
} from '../model/deposit';
import { BinShaper } from './bin-shaper';
import { CHIP, FIELD } from './deposit-fields';
import { RangeMap } from './range-map';
import { RangePresets } from './range-presets';

const STEP_BUTTON =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-seg bg-fill-2 text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-4 hover:text-white disabled:pointer-events-none disabled:opacity-35';

const shown = (value: number) => {
  const text = priceText(value);
  return text ? (formatPrice(text) ?? text) : '';
};

/** What the range is typed in (owner, 2026-10-22): the pool price, the base token's market cap, or bins from the active bin. */
export type RangeUnit = 'price' | 'mc' | 'bins';

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
/** A market cap to type over: compact, but to four significant places, as a narrow range's two differ by little. */
const capText = (usd: number) => {
  const [unit, size] =
    usd >= 1e12 ? ['T', 1e12] : usd >= 1e9 ? ['B', 1e9] : usd >= 1e6 ? ['M', 1e6] : usd >= 1e3 ? ['K', 1e3] : ['', 1];
  const scaled = usd / (size as number);
  return `$${scaled.toFixed(scaled >= 100 ? 1 : scaled >= 10 ? 2 : 3)}${unit}`;
};
/** A typed figure: digits with commas, a `$`, and for a market cap a K, M, B or T after it. */
const parseFigure = (text: string) => {
  const match = /^\s*\$?\s*([\d.,]+)\s*([kmbt])?\s*$/i.exec(text);
  if (!match?.[1]) return Number.NaN;
  return Number(match[1].replace(/,/g, '')) * (SUFFIX[match[2]?.toLowerCase() ?? ''] ?? 1);
};

/**
 * One end of the range, as the `rebuild` branch's price box: its name and how far it sits from the price (`price` at
 * it), the edge to type, and a step down and up (a bin of a bin pool, a percent elsewhere), nothing more (owner,
 * 2026-10-22). The edge is typed in the unit the picker shows (owner, 2026-10-22): the price; the base token's market
 * cap at that price; or on a bin pool the bin it ends at, counted from the active bin (0), negative below it. Min is
 * always at the left and Max at the right, whichever side of the price the range is on.
 */
function Bound({
  edge,
  range,
  price,
  grid,
  unit,
  marketCap,
  onRange,
}: {
  edge: 'low' | 'high';
  range: PriceRange;
  price: number;
  grid: Grid;
  unit: RangeUnit;
  /** The base token's market cap at `price`, in US dollars, or null when it is not known. */
  marketCap: number | null;
  onRange: (range: PriceRange) => void;
}) {
  const value = range[edge];
  const [typed, setTyped] = useState<string | null>(null);
  // The box shows the edge as it moves, until the user types into it; a new unit shows it afresh too.
  const [last, setLast] = useState({ value, unit });
  if (last.value !== value || last.unit !== unit) {
    setLast({ value, unit });
    setTyped(null);
  }
  const binGrid = grid.kind === 'bins' ? grid : null;
  const active = binGrid ? binIndexOf(binGrid, price) : 0;
  const capPerPrice = marketCap !== null && price > 0 ? marketCap / price : null;
  // The bin the edge ends at: the range's lowest bin for Min, its highest for Max.
  const bin = binGrid
    ? (edge === 'low' ? rangeBins(binGrid, range).from : rangeBins(binGrid, range).to - 1) - active
    : 0;
  const offset = percentOf(value, price);
  const name = edge === 'low' ? 'Min' : 'Max';
  // At the limit of one position the edge steps inward only.
  const full = (binsOf(grid, range) ?? 0) >= BIN_WARNING.most;
  // At the active bin the edge steps outward only: a range keeps the bin of the price.
  const atActive = binGrid
    ? edge === 'low'
      ? rangeBins(binGrid, range).from >= active
      : rangeBins(binGrid, range).to <= active + 1
    : false;
  const display =
    unit === 'bins'
      ? `${bin > 0 ? '+' : ''}${bin}`
      : unit === 'mc'
        ? capPerPrice
          ? capText(value * capPerPrice)
          : ''
        : shown(value);
  const parsed =
    typed === null
      ? null
      : unit === 'bins'
        ? /^\s*[-+]?\d+\s*$/.test(typed)
          ? Number(typed)
          : Number.NaN
        : parseFigure(typed);
  const problem =
    parsed === null
      ? null
      : unit === 'bins'
        ? Number.isFinite(parsed)
          ? null
          : 'A whole number of bins'
        : parsed > 0
          ? null
          : unit === 'mc'
            ? 'A market cap is above zero'
            : 'A price is above zero';
  // The edge in price, from what was typed: a bin's lower edge for Min, its upper for Max.
  const priceOf = (figure: number) =>
    unit === 'bins' && binGrid
      ? binEdge(binGrid, active + figure + (edge === 'high' ? 1 : 0))
      : unit === 'mc' && capPerPrice
        ? figure / capPerPrice
        : figure;
  const commit = () => {
    if (parsed === null || problem) return;
    onRange(moveEdge(grid, range, edge, priceOf(parsed), price));
    setTyped(null);
  };
  const label = unit === 'bins' ? `${name} bin` : unit === 'mc' ? `${name} MC` : `${name} price`;
  return (
    <div className={cn(FIELD, 'min-w-0 flex-1 gap-1.5 px-3 py-2.5', problem && 'inset-ring-neg/60')}>
      <span className="flex items-center justify-between gap-2">
        <label htmlFor={`range-${edge}`} className="text-fg-dim text-meta">
          {label}
        </label>
        <span
          className={cn(
            'num rounded-tag px-1.5 text-caps',
            Math.abs(offset) < 0.05
              ? 'bg-fill-3 text-fg-soft'
              : offset < 0
                ? 'bg-bear/12 text-bear'
                : 'bg-bull/12 text-bull',
          )}
        >
          {Math.abs(offset) < 0.05 ? 'price' : `${offset > 0 ? '+' : ''}${offset.toFixed(1)}%`}
        </span>
      </span>
      <span data-range-entry className="flex items-center gap-1.5">
        <input
          id={`range-${edge}`}
          inputMode={unit === 'bins' ? 'numeric' : 'decimal'}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={problem !== null}
          value={typed ?? display}
          onChange={(event) =>
            setTyped(event.target.value.replace(unit === 'bins' ? /[^\d+-]/g : /[^\d.,$kmbtKMBT]/g, '').slice(0, 24))
          }
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            if (event.key === 'Escape') setTyped(null);
          }}
          className="num h-7 w-full min-w-0 bg-transparent font-semibold text-white outline-none"
        />
        <button
          type="button"
          aria-label={`${label} down`}
          disabled={(full && edge === 'low') || (atActive && edge === 'high')}
          onClick={() => onRange(stepEdge(grid, range, edge, -1, price))}
          className={STEP_BUTTON}
        >
          <Minus aria-hidden className="size-3" />
        </button>
        <button
          type="button"
          aria-label={`${label} up`}
          disabled={(full && edge === 'high') || (atActive && edge === 'low')}
          onClick={() => onRange(stepEdge(grid, range, edge, 1, price))}
          className={STEP_BUTTON}
        >
          <Plus aria-hidden className="size-3" />
        </button>
      </span>
      {problem ? <span className="text-meta text-neg">{problem}</span> : null}
    </div>
  );
}

type RangePickerProps = {
  depth: Depth;
  price: number;
  grid: Grid;
  /** The range, or null for full range. */
  range: PriceRange | null;
  onRange: (range: PriceRange | null) => void;
  /** How a bin pool deposit spreads over its bins, and the cells of each bin of the range it gives. */
  shape: BinShape;
  onShape: (shape: BinShape) => void;
  shaped: Shaped | null;
  /** The pool's grid step, for the line that names it: a tick spacing or a bin step in basis points. */
  spacing: { kind: 'tick-spacing' | 'bin-step'; value: number } | null;
  problem: string | null;
  /** What the panel did to the range the user asked for, in words, or null. */
  notice: string | null;
  baseSymbol: string;
  quoteSymbol: string;
  /** What the deposit is worth in US dollars, and the two tokens' prices, for what each bin of the shape holds. */
  worth: number | null;
  prices: { base: number; quote: number };
  /** The base token's market cap at the price, in US dollars, for a range typed in market cap; null when unknown. */
  marketCap: number | null;
  /** The price range of the settings, while the range is the one it placed; null once the range was moved by hand. */
  setting: { low: number; high: number } | null;
  /** Makes a range from the price the setting, and places it, as quick settings would. */
  onSetting: (low: number, high: number) => void;
};

/**
 * The range of a deposit, as the `rebuild` branch picks it (owner, 2026-10-15): the picture with its two handles, the
 * five presets with the spread of the range and the icon that edits them (owner, 2026-10-22), the Min and Max boxes,
 * then the mix of the two tokens. A preset is the price range of the settings too, so the two always agree; a range
 * moved by hand on the picture, the chart, the boxes or the mix is the deposit's own, and no preset is lit. A range
 * may lie on one side of the price, where it takes one token. On a tick pool the range is rounded to its tick spacing when it is
 * sent; on a bin pool the edges stand on its bins and the strategy spreads the deposit.
 */
export function RangePicker({
  depth,
  price,
  grid,
  range,
  onRange,
  shape,
  onShape,
  shaped,
  spacing,
  problem,
  notice,
  baseSymbol,
  quoteSymbol,
  marketCap,
  worth,
  prices,
  setting,
  onSetting,
}: RangePickerProps) {
  const [unit, setUnit] = useState<RangeUnit>('price');
  const spread = range && price > 0 ? ((range.high - range.low) / price) * 100 : null;

  const binGrid = grid.kind === 'bins' ? grid : null;
  // The units the range can be typed in: always the price, the market cap when it is known, bins on a bin pool.
  const units = [
    { value: 'price' as const, label: 'Price' },
    ...(marketCap !== null && marketCap > 0 ? [{ value: 'mc' as const, label: 'MC' }] : []),
    ...(binGrid ? [{ value: 'bins' as const, label: 'Bins' }] : []),
  ];
  const shownUnit = units.some((item) => item.value === unit) ? unit : 'price';
  const unitPicker =
    units.length > 1 ? (
      <Segmented aria-label="Range in" value={shownUnit} onValueChange={setUnit} options={units} />
    ) : null;
  const chart =
    range && grid.kind !== 'none' ? (
      <RangeMap bins={depth.bins} price={price} range={range} grid={grid} onChange={onRange} />
    ) : (
      <p className="rounded-panel bg-well px-4 py-3 text-fg-soft text-meta inset-ring inset-ring-line">
        Full range holds every price: it never leaves its range, and earns less of each swap than a narrow one.
      </p>
    );
  const bounds = range ? (
    <div className="flex gap-2">
      {(['low', 'high'] as const).map((edge) => (
        <Bound
          key={edge}
          edge={edge}
          range={range}
          price={price}
          grid={grid}
          unit={shownUnit}
          marketCap={marketCap}
          onRange={onRange}
        />
      ))}
    </div>
  ) : null;
  const split =
    range && price > 0 ? (
      <TokenSplit
        share={shareInRange(grid, range, price, shaped?.levels ?? null)}
        baseSymbol={baseSymbol}
        quoteSymbol={quoteSymbol}
        mixed={shaped !== null && shape.mix !== null}
        {...(shaped && sideOf(range, price) === 'both'
          ? { onMix: (mix: number | null) => onShape({ ...shape, mix }) }
          : {})}
      />
    ) : null;
  const messages = (
    <>
      {notice ? <p className="text-fg-dim text-meta">{notice}</p> : null}
      {problem ? (
        <p role="alert" className="text-meta text-neg">
          {problem}
        </p>
      ) : null}
    </>
  );

  // A bin pool (owner, 2026-10-22: the picker of a liquidity book, kept simple): where first, then how. Where is the
  // range: the presets of the settings, as every pool has them, the map of the pool's liquidity it sits on, its two
  // edges typed in price, market cap or bins, and the bins it holds of the protocol's limit, the bin step and the
  // active bin. How is the shape of the deposit over those bins and the split of the two tokens it makes.
  if (binGrid && range)
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <PanelLabel>Range presets</PanelLabel>
            <span className="num text-fg-dim text-meta">
              Spread <span className="text-white">{spread === null ? '—' : `${spread.toFixed(1)}%`}</span>
            </span>
          </div>
          <RangePresets value={setting} onPick={onSetting} />
        </div>
        {chart}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <PanelLabel>Range</PanelLabel>
            {unitPicker}
          </div>
          {bounds}
        </div>
        {messages}
        {shaped ? (
          <div className="flex flex-col gap-4 border-line-soft border-t pt-4">
            <BinShaper
              grid={binGrid}
              range={range}
              price={price}
              shape={shape}
              onShape={onShape}
              shaped={shaped}
              baseSymbol={baseSymbol}
              quoteSymbol={quoteSymbol}
              worth={worth}
              prices={prices}
            />
            {split}
          </div>
        ) : null}
      </div>
    );

  // A tick pool: the same order, where then the split; full range has no map to draw.
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <PanelLabel>Range presets</PanelLabel>
          <span className="num text-fg-dim text-meta">
            Spread{' '}
            <span className="text-white">
              {range === null ? 'Full' : spread === null ? '—' : `${spread.toFixed(1)}%`}
            </span>
          </span>
        </div>
        <RangePresets value={setting} onPick={onSetting} />
      </div>
      {chart}

      {range ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <PanelLabel>Range</PanelLabel>
            {unitPicker}
          </div>
          {bounds}
        </div>
      ) : null}
      {split}

      {grid.kind === 'ticks' && range && spacing?.kind === 'tick-spacing' ? (
        <span className="text-fg-dim text-meta">
          Rounded to the pool&apos;s tick spacing of {spacing.value} when it is sent.
        </span>
      ) : null}
      {messages}
    </div>
  );
}

/**
 * How the deposit splits between the two tokens in the range chosen (owner, 2026-10-22: it follows the range and
 * never moves it): the quote token's part, held below the price, in the chart's colour for that side, and the base
 * token's part above it. A range on one side of the price holds one token only. On a bin pool whose range holds the
 * price the split is the user's to set (owner, 2026-10-22): the knob lowers the bins of the side that has too much
 * (`BinShape.mix`), and Reset gives the shape its own split again.
 */
function TokenSplit({
  share,
  baseSymbol,
  quoteSymbol,
  mixed,
  onMix,
}: {
  share: number;
  baseSymbol: string;
  quoteSymbol: string;
  mixed: boolean;
  onMix?: (mix: number | null) => void;
}) {
  const quote = Math.round(share * 100);
  const bar = (
    <div
      role="img"
      aria-label={`${quote}% ${quoteSymbol} and ${100 - quote}% ${baseSymbol} by value`}
      className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-pill"
    >
      {quote > 0 ? (
        <span className="split-part rounded-pill bg-mix-quote/80" style={{ '--part': quote } as CSSProperties} />
      ) : null}
      {quote < 100 ? (
        <span className="split-part rounded-pill bg-mix-base/60" style={{ '--part': 100 - quote } as CSSProperties} />
      ) : null}
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <PanelLabel>Token mix</PanelLabel>
        {onMix && mixed ? (
          <button type="button" onClick={() => onMix(null)} className={CHIP}>
            Reset
          </button>
        ) : onMix ? (
          <span className="text-fg-dim text-meta">Drag to set</span>
        ) : null}
      </div>
      {onMix ? (
        <div className="relative flex h-5 items-center">
          {bar}
          <input
            type="range"
            min={1}
            max={99}
            step={1}
            value={quote}
            aria-label={`Part of the deposit in ${quoteSymbol}`}
            aria-valuetext={`${quote}% ${quoteSymbol}, ${100 - quote}% ${baseSymbol}`}
            onChange={(event) => onMix(Number(event.target.value) / 100)}
            className="peer absolute inset-0 w-full cursor-ew-resize opacity-0"
          />
          <span
            aria-hidden
            className="at-x pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white ring-4 ring-ink/60 transition-shadow duration-200 ease-ui peer-hover:ring-white/15 peer-focus-visible:ring-ring"
            style={{ '--x': `${quote}%` } as CSSProperties}
          />
        </div>
      ) : (
        bar
      )}
      <div className="num flex items-center justify-between gap-3 text-meta">
        <span className="flex items-center gap-1.5">
          <i aria-hidden className="size-2 rounded-tag bg-mix-quote/80" />
          <span className="text-white">{quoteSymbol}</span> <span className="text-fg-soft">{quote}%</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="text-fg-soft">{100 - quote}%</span> <span className="text-white">{baseSymbol}</span>
          <i aria-hidden className="size-2 rounded-tag bg-mix-base/60" />
        </span>
      </div>
      {quote === 0 || quote === 100 ? (
        <span className="text-fg-dim text-meta">One token only, until the price enters the range.</span>
      ) : null}
    </div>
  );
}
