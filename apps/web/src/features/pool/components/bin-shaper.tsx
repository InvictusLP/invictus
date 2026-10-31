'use client';

import { Redo2, Undo2 } from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { PanelLabel } from '@/components/ui/panel';
import { cn } from '@/lib/cn';
import { formatPrice, formatTokenAmount, formatUsd } from '@/lib/format';
import {
  type BinShape,
  binEdge,
  type Grid,
  type PriceRange,
  priceText,
  SHAPE_ROWS,
  type Shaped,
  type ShapePreset,
} from '../model/deposit';
import { STRATEGY_HINT, STRATEGY_LABEL } from '../model/zap';
import { CHIP } from './deposit-fields';

/** The space above the cells for the price marker, and the pitch of a row of cells. */
const MARKER = 40;
const ROW = 14;
const GRID_HEIGHT = SHAPE_ROWS * ROW - 2;
const PRESETS: readonly ShapePreset[] = ['spot', 'curve', 'bid-ask'];
/** How many steps back undo reaches. */
const HISTORY = 50;

const ICON_BUTTON =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-seg text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white disabled:pointer-events-none disabled:opacity-35';

const shown = (value: number) => {
  const text = priceText(value);
  return text ? (formatPrice(text) ?? text) : '—';
};

type BinShaperProps = {
  grid: Extract<Grid, { kind: 'bins' }>;
  range: PriceRange;
  price: number;
  shape: BinShape;
  onShape: (shape: BinShape) => void;
  /** The cells of each bin of the range, lowest first, from bin index `from`, and whether any were painted. */
  shaped: Shaped;
  baseSymbol: string;
  quoteSymbol: string;
  /** What the deposit is worth in US dollars, and the two tokens' prices, to say what each column holds; null before an amount. */
  worth: number | null;
  prices: { base: number; quote: number };
};

/** The most columns the grid draws: past it, neighbouring bins share a column, so a wide range stays one to paint. */
const MOST_COLUMNS = 28;

/**
 * The shape of a bin pool deposit as a grid of cells, a column to each bin of the range, or to a few side by side on a
 * wide one ("Shape it" of Meteora's DLMM Pro). A column's height is the share of the deposit its bin takes; the bins
 * below the price hold the quote token and are drawn in its colour, those above the base token in its, and the bin of
 * the price both. A preset fills the grid; a press or a drag over it paints the columns up to the row under the pointer
 * (a press on the top cell of a column takes that cell away), and the shape becomes the user's own. Undo and redo walk
 * back and forth through the changes. From the keyboard the grid is one slider: the arrows left and right pick a bin,
 * up and down change its height.
 */
export function BinShaper({
  grid,
  range,
  price,
  shape,
  onShape,
  shaped,
  baseSymbol,
  quoteSymbol,
  worth,
  prices,
}: BinShaperProps) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<{ column: number; height: number } | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [past, setPast] = useState<BinShape[]>([]);
  const [future, setFuture] = useState<BinShape[]>([]);
  // The shape as the stroke under way left it, ahead of the next render, and the column it last painted.
  const stroke = useRef<{ column: number; shape: BinShape } | null>(null);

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

  // A column is one bin, or on a wide range `group` bins side by side (a wide range was too many
  // bins to shape): it stands at their mean height, and painting it paints all of them.
  const { from, levels: binCells } = shaped;
  const binCount = binCells.length;
  const group = Math.max(1, Math.ceil(binCount / MOST_COLUMNS));
  const count = Math.ceil(binCount / group);
  const firstBin = (column: number) => column * group;
  const endBin = (column: number) => Math.min(binCount, (column + 1) * group);
  const cells = Array.from({ length: count }, (_, column) => {
    const part = binCells.slice(firstBin(column), endBin(column));
    return part.reduce((sum, cell) => sum + cell, 0) / Math.max(1, part.length);
  });
  const pitch = count > 0 ? width / count : width;
  const gap = pitch >= 8 ? 2 : 1;
  const binTotal = binCells.reduce((sum, cell) => sum + cell, 0);
  const strategy = shaped.custom ? 'custom' : shape.preset;

  // Where the price stands across the grid, in pixels from its left edge; outside it when the range is on one side.
  const priceX = count > 0 ? (Math.log(price / binEdge(grid, from)) / Math.log(1 + grid.step) / group) * pitch : 0;
  const inside = priceX >= 0 && priceX <= width;
  const markerX = Math.min(width - 56, Math.max(56, priceX));

  const record = (before: BinShape) => {
    setPast((list) => [...list.slice(-(HISTORY - 1)), before]);
    setFuture([]);
  };
  // Paints columns `a` to `b` to a height. Over a set token mix, the shape as drawn becomes the user's own first, every
  // bin of the range at the height it shows, so a stroke never jumps the columns it did not touch.
  const paint = (base: BinShape, a: number, b: number, height: number): BinShape => {
    const painted: Record<number, number> = { ...base.painted };
    if (base.mix !== null)
      binCells.forEach((cell, bin) => {
        painted[from + bin] = Math.round(cell);
      });
    for (let bin = firstBin(Math.min(a, b)); bin < endBin(Math.max(a, b)); bin += 1) painted[from + bin] = height;
    return { preset: base.preset, painted, mix: null };
  };
  const choose = (preset: ShapePreset) => {
    if (preset === shape.preset && !shaped.custom) return;
    record(shape);
    onShape({ preset, painted: {}, mix: shape.mix });
  };
  const undo = () => {
    const before = past[past.length - 1];
    if (!before) return;
    setPast(past.slice(0, -1));
    setFuture([shape, ...future]);
    onShape(before);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast([...past, shape]);
    onShape(next);
  };

  const at = (event: PointerEvent<SVGSVGElement>) => {
    const rect = svg.current?.getBoundingClientRect();
    if (!rect || count === 0) return null;
    const column = Math.min(count - 1, Math.max(0, Math.floor((event.clientX - rect.left) / pitch)));
    const height = Math.min(
      SHAPE_ROWS,
      Math.max(0, SHAPE_ROWS - Math.floor((event.clientY - rect.top - MARKER) / ROW)),
    );
    return { column, height };
  };
  const press = (event: PointerEvent<SVGSVGElement>) => {
    const point = at(event);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    record(shape);
    // A press on the top cell of a column takes it away, so a column can be lowered by a cell where it stands.
    const height = point.height === Math.ceil(cells[point.column] ?? 0) ? point.height - 1 : point.height;
    const next = paint(shape, point.column, point.column, Math.max(0, height));
    stroke.current = { column: point.column, shape: next };
    setCursor(point.column);
    onShape(next);
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const point = at(event);
    if (!point) return;
    setHover(point);
    const current = stroke.current;
    if (!current) return;
    // Every column between the last one painted and this one takes the height, so a quick drag leaves no gaps.
    const next = paint(current.shape, current.column, point.column, point.height);
    stroke.current = { column: point.column, shape: next };
    onShape(next);
  };
  const release = () => {
    stroke.current = null;
  };

  const key = (event: KeyboardEvent<SVGGElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (count === 0) return;
    const column = cursor ?? Math.min(count - 1, Math.max(0, Math.floor(priceX / pitch)));
    const height = Math.round(cells[column] ?? 0);
    // A Map, so the key names are strings rather than PascalCase properties the linter reads as components.
    const moves = new Map<string, () => void>([
      ['ArrowLeft', () => setCursor(Math.max(0, column - 1))],
      ['ArrowRight', () => setCursor(Math.min(count - 1, column + 1))],
      ['Home', () => setCursor(0)],
      ['End', () => setCursor(count - 1)],
      [
        'ArrowUp',
        () => {
          if (height >= SHAPE_ROWS) return;
          record(shape);
          onShape(paint(shape, column, column, height + 1));
        },
      ],
      [
        'ArrowDown',
        () => {
          if (height <= 0) return;
          record(shape);
          onShape(paint(shape, column, column, height - 1));
        },
      ],
    ]);
    const run = moves.get(event.key);
    if (!run) return;
    event.preventDefault();
    setCursor(column);
    run();
  };

  // The bin the pointer is over, or the one the keys picked, for the line under the grid.
  const shownColumn = hover?.column ?? cursor;
  const shownCells = shownColumn === null ? null : (cells[shownColumn] ?? null);
  const focusText = (column: number) =>
    `${group > 1 ? `Bins ${firstBin(column) + 1} to ${endBin(column)}` : `Bin ${column + 1}`} of ${binCount} from ${shown(binEdge(grid, from + firstBin(column)))}: ${Math.round(cells[column] ?? 0)} of ${SHAPE_ROWS} cells`;
  // What a column holds: its part of the deposit, and in US dollars and tokens once there is an amount.
  const holding = (column: number) => {
    let quote = 0;
    let all = 0;
    for (let bin = firstBin(column); bin < endBin(column); bin += 1) {
      const low = binEdge(grid, from + bin);
      const high = low * (1 + grid.step);
      const cell = binCells[bin] ?? 0;
      const part = high <= price ? 1 : low >= price ? 0 : Math.log(price / low) / Math.log(high / low);
      quote += cell * part;
      all += cell;
    }
    const share = binTotal > 0 ? all / binTotal : 0;
    const usd = worth !== null && worth > 0 ? worth * share : null;
    const quoteUsd = usd !== null && all > 0 ? (usd * quote) / all : 0;
    const tokens = [
      quoteUsd > 0 && prices.quote > 0
        ? `${formatTokenAmount(String(quoteUsd / prices.quote)) ?? ''} ${quoteSymbol}`
        : null,
      usd !== null && usd - quoteUsd > 0 && prices.base > 0
        ? `${formatTokenAmount(String((usd - quoteUsd) / prices.base)) ?? ''} ${baseSymbol}`
        : null,
    ].filter(Boolean);
    return { share, usd, tokens: tokens.join(' + ') };
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <PanelLabel>Shape</PanelLabel>
        <div className="flex items-center gap-1">
          {PRESETS.map((preset) => {
            const on = !shaped.custom && preset === shape.preset;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={on}
                onClick={() => choose(preset)}
                className={cn(CHIP, on && 'bg-white/10 text-white hover:bg-white/10')}
              >
                {STRATEGY_LABEL[preset]}
              </button>
            );
          })}
          <span className={cn(CHIP, 'pointer-events-none', shaped.custom ? 'bg-white/10 text-white' : 'opacity-40')}>
            {STRATEGY_LABEL.custom}
          </span>
          <span aria-hidden className="mx-0.5 h-4 w-px bg-edge" />
          <button type="button" aria-label="Undo" disabled={past.length === 0} onClick={undo} className={ICON_BUTTON}>
            <Undo2 aria-hidden className="size-3.5" />
          </button>
          <button type="button" aria-label="Redo" disabled={future.length === 0} onClick={redo} className={ICON_BUTTON}>
            <Redo2 aria-hidden className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="rounded-panel bg-well px-3 pt-2 pb-3 inset-ring inset-ring-line">
        <div ref={box} className="relative select-none">
          <span
            className={cn(
              'num at-x pointer-events-none absolute top-0 flex -translate-x-1/2 flex-col items-center rounded-control bg-fill-4 px-2 py-1 leading-tight inset-ring inset-ring-edge backdrop-blur-sm',
              !inside && 'opacity-70',
            )}
            style={{ '--x': `${markerX}px` } as CSSProperties}
          >
            <span className="text-caps text-fg-dim">
              {inside ? 'Current price' : priceX < 0 ? '← Current price' : 'Current price →'}
            </span>
            <span className="font-semibold text-meta text-white">
              {shown(price)} {quoteSymbol}
            </span>
          </span>
          <svg
            ref={svg}
            role="presentation"
            width={width}
            height={MARKER + GRID_HEIGHT}
            viewBox={`0 0 ${width} ${MARKER + GRID_HEIGHT}`}
            className="block cursor-crosshair touch-none"
            onPointerDown={press}
            onPointerMove={move}
            onPointerUp={release}
            onPointerCancel={release}
            onLostPointerCapture={release}
            onPointerLeave={() => setHover(null)}
          >
            <g
              role="slider"
              tabIndex={0}
              aria-label="Shape of the deposit"
              aria-valuemin={0}
              aria-valuemax={SHAPE_ROWS}
              aria-valuenow={Math.round(cells[cursor ?? 0] ?? 0)}
              aria-valuetext={focusText(cursor ?? 0)}
              aria-orientation="vertical"
              className="outline-none"
              onKeyDown={key}
              onBlur={() => setCursor(null)}
            >
              <rect x={0} y={MARKER} width={width} height={GRID_HEIGHT} className="fill-transparent" />
              {cells.map((height, column) => {
                const low = binEdge(grid, from + firstBin(column));
                const high = binEdge(grid, from + endBin(column));
                const x = column * pitch;
                const wide = Math.max(1, pitch - gap);
                // The part of the bin below the price: all of it holds the quote token, none of it, or the bin of the
                // price, split where the price stands in it.
                const part = high <= price ? 1 : low >= price ? 0 : Math.log(price / low) / Math.log(high / low);
                const hovered = hover?.column === column;
                const picked = cursor === column;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: one column to a bin of the range, in order
                  <g key={column}>
                    {Array.from({ length: SHAPE_ROWS }, (_, row) => {
                      const level = SHAPE_ROWS - row;
                      // How much of this cell the column fills: a shape lowered by the token mix ends part way up one.
                      const fill = Math.min(1, Math.max(0, height - (level - 1)));
                      const preview = hovered && fill < 1 && level <= (hover?.height ?? 0);
                      const y = MARKER + row * ROW;
                      const tall = (ROW - 2) * (fill < 0.12 ? 0 : fill);
                      const top = y + (ROW - 2) - tall;
                      const round = Math.min(2, wide / 3);
                      return (
                        // biome-ignore lint/suspicious/noArrayIndexKey: eight fixed rows
                        <g key={row}>
                          {tall < ROW - 2 ? (
                            <rect
                              x={x}
                              y={y}
                              width={wide}
                              height={ROW - 2}
                              rx={round}
                              className={cn(
                                'transition-colors duration-150 ease-ui',
                                preview ? 'fill-white/20' : hovered || picked ? 'fill-fill-5' : 'fill-fill-3',
                              )}
                            />
                          ) : null}
                          {tall > 0 && part > 0 ? (
                            <rect
                              x={x}
                              y={top}
                              width={wide * part}
                              height={tall}
                              rx={part === 1 ? round : 0}
                              className={cn(
                                'transition-colors duration-150 ease-ui',
                                hovered ? 'fill-mix-quote' : 'fill-mix-quote/80',
                              )}
                            />
                          ) : null}
                          {tall > 0 && part < 1 ? (
                            <rect
                              x={x + wide * part}
                              y={top}
                              width={wide * (1 - part)}
                              height={tall}
                              rx={part === 0 ? round : 0}
                              className={cn(
                                'transition-colors duration-150 ease-ui',
                                hovered ? 'fill-light/90' : 'fill-light/65',
                              )}
                            />
                          ) : null}
                        </g>
                      );
                    })}
                    {picked ? (
                      <rect
                        x={x - 1.5}
                        y={MARKER - 1.5}
                        width={wide + 3}
                        height={GRID_HEIGHT + 3}
                        rx={3}
                        fill="none"
                        strokeWidth={1.5}
                        className="stroke-ring"
                      />
                    ) : null}
                  </g>
                );
              })}
            </g>
            {inside ? (
              <line
                x1={priceX}
                x2={priceX}
                y1={MARKER - 6}
                y2={MARKER + GRID_HEIGHT}
                strokeDasharray="2 3"
                className="pointer-events-none stroke-white/80"
              />
            ) : null}
          </svg>
        </div>
      </div>

      <div className="num flex items-center justify-between gap-3 text-fg-dim text-meta">
        <span>{shown(range.low)}</span>
        {shownColumn !== null && shownCells !== null ? (
          <span className="truncate font-sans">
            {(() => {
              const held = holding(shownColumn);
              return held.usd !== null ? (
                <>
                  <span className="text-white">{formatUsd(String(held.usd))}</span> {held.tokens}
                </>
              ) : (
                <>
                  <span className="text-white">{(held.share * 100).toFixed(1)}%</span> of the deposit
                </>
              );
            })()}
            {group > 1 ? ` in ${endBin(shownColumn) - firstBin(shownColumn)} bins` : ''}
          </span>
        ) : (
          <span className="flex items-center gap-3 font-sans">
            <span className="inline-flex items-center gap-1.5">
              <i aria-hidden className="size-2 rounded-tag bg-mix-quote/80" />
              {quoteSymbol}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i aria-hidden className="size-2 rounded-tag bg-light/65" />
              {baseSymbol}
            </span>
          </span>
        )}
        <span>{shown(range.high)}</span>
      </div>
      <span className="text-fg-dim text-meta">
        {STRATEGY_HINT[strategy]}.{' '}
        {shaped.custom ? 'Pick a preset to start again.' : 'Drag over the bins to shape it your way.'}
      </span>
    </div>
  );
}
