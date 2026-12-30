// The range and the two amounts of a deposit, as the deposit panel of the `rebuild` branch works them out
// (`web/components/app/workstation-view.tsx:3216-3800` and `range-picker.tsx:29-83`). A range is two prices and may lie
// on one side of the price, where it takes one token only. Every figure here is a display figure in floating point:
// the API's quote decides the exact amounts, and what is sent is its decimal strings.

import { BIN_WARNING, type Depth, type PoolDetail, type ZapStrategy } from '@invictus/schemas';

/** Which tokens a range takes at this price: the quote token below it, the base token above it, or both. */
export type Side = 'down' | 'up' | 'both';
export type PriceRange = { low: number; high: number };
export type Amounts = { base: string; quote: string };

/** How a grid places the edges of a range: bins of a step from a fixed origin, or free prices (rounded when sent). */
export type Grid = { kind: 'bins'; origin: number; step: number } | { kind: 'ticks' } | { kind: 'none' };

/** How the pool's grid places a range: its bins from their origin, free prices on ticks, or nothing to place. */
export const gridOf = (depth: Depth, spacing: PoolDetail['pool']['spacing']): Grid =>
  depth.grid === 'bins' && spacing?.kind === 'bin-step' && depth.bins[0]
    ? { kind: 'bins', origin: Number(depth.bins[0].low), step: spacing.value / 10_000 }
    : depth.grid === 'ticks'
      ? { kind: 'ticks' }
      : { kind: 'none' };

export const sideOf = (range: PriceRange, price: number): Side =>
  range.high <= price ? 'down' : range.low >= price ? 'up' : 'both';

/** What constant liquidity `liquidity` holds between two prices, in token units, priced in the quote token. */
const amountsIn = (liquidity: number, range: PriceRange, price: number) => ({
  quote: range.low < price ? liquidity * (Math.sqrt(Math.min(range.high, price)) - Math.sqrt(range.low)) : 0,
  base: range.high > price ? liquidity * (1 / Math.sqrt(Math.max(range.low, price)) - 1 / Math.sqrt(range.high)) : 0,
});

/** The part of a deposit's value in the quote token: all of it below the price, none above, the curve's share between. */
export const quoteShareOf = (range: PriceRange, price: number) => {
  if (!(range.high > range.low) || !(price > 0)) return 0.5;
  const side = sideOf(range, price);
  if (side === 'down') return 1;
  if (side === 'up') return 0;
  const unit = amountsIn(1, range, price);
  const quote = unit.quote;
  const base = unit.base * price;
  return quote + base > 0 ? quote / (quote + base) : 0.5;
};

/** The amount of the other token a two-sided range needs to match the one typed, in token units. */
const pairedAmount = (range: PriceRange, price: number, typed: 'quote' | 'base', amount: number) => {
  const unit = amountsIn(1, range, price);
  if (typed === 'quote') return unit.quote > 0 ? (amount / unit.quote) * unit.base : 0;
  return unit.base > 0 ? (amount / unit.base) * unit.quote : 0;
};

/** A token amount as the user would type it: enough places to mean something, no trailing zeros, never `1e-7`. */
export const amountText = (value: number, down = false) => {
  if (!Number.isFinite(value) || value <= 0) return '';
  const places = value >= 1000 ? 2 : value >= 1 ? 4 : Math.min(18, 4 - Math.floor(Math.log10(value)));
  // `down` for an amount that must not pass what is held: rounded down, never up past it.
  const text = (down ? Math.floor(value * 10 ** places) / 10 ** places : value).toFixed(places);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
};

/** The value of the two amounts together, in US dollars. */
export const worthOf = (amounts: Amounts, prices: { base: number; quote: number }) =>
  (Number(amounts.base) || 0) * prices.base + (Number(amounts.quote) || 0) * prices.quote;

/**
 * A budget in US dollars split as a range takes it: one token alone on one side of the price, the curve's split
 * across it. How `rebuild` fills the amounts from "Fund with" and from a percent of a balance, and how it keeps the
 * value of the deposit when the range moves.
 */
export const splitBudget = (
  usd: number,
  range: PriceRange,
  price: number,
  prices: { base: number; quote: number },
  /** The part in the quote token: the curve's, or on a bin pool the shape's (`shareInRange`). */
  share = quoteShareOf(range, price),
): Amounts => {
  if (!(usd > 0)) return { base: '', quote: '' };
  return {
    quote: share > 0 && prices.quote > 0 ? amountText((usd * share) / prices.quote) : '',
    base: share < 1 && prices.base > 0 ? amountText((usd * (1 - share)) / prices.base) : '',
  };
};

/** The ±10% range `rebuild` falls back to when a token is typed that a one-sided range does not take. */
const TWO_SIDED = { below: -10, above: 10 } as const;

/**
 * What typing an amount does (`typedAmount` of `rebuild`): on a two-sided range the other amount follows the curve's
 * ratio; on a one-sided range, typing the token it does not take turns the range two-sided (±10%) when the other
 * amount is there, and to the side of that token when it is not (`+50%` for the base, `−20%` for the quote).
 * Emptying an amount of a two-sided range empties the other.
 */
export const afterTyping = (
  amounts: Amounts,
  typed: 'quote' | 'base',
  text: string,
  range: PriceRange,
  price: number,
): { amounts: Amounts; reshape: { below: number; above: number } | null } => {
  const next = { ...amounts, [typed]: text };
  const value = Number(text);
  const side = sideOf(range, price);
  const other = typed === 'quote' ? 'base' : 'quote';
  if (!text.trim() || !Number.isFinite(value) || value <= 0)
    return { amounts: side === 'both' ? { ...next, [other]: '' } : next, reshape: null };
  if ((side === 'down' && typed === 'base') || (side === 'up' && typed === 'quote')) {
    const held = Number(amounts[other]) || 0;
    if (held > 0 && price > 0) {
      const wide = { low: price * (1 + TWO_SIDED.below / 100), high: price * (1 + TWO_SIDED.above / 100) };
      return {
        amounts: { ...next, [other]: amountText(pairedAmount(wide, price, typed, value)) },
        reshape: TWO_SIDED,
      };
    }
    return { amounts: next, reshape: typed === 'base' ? { below: 0, above: 50 } : { below: -20, above: 0 } };
  }
  if (side === 'both' && range.high > range.low && price > 0)
    return { amounts: { ...next, [other]: amountText(pairedAmount(range, price, typed, value)) }, reshape: null };
  return { amounts: next, reshape: null };
};

/** An edge moved onto the pool's grid: the nearest bin edge of a bin pool, the price itself elsewhere. */
const snapEdge = (grid: Grid, price: number) => {
  if (grid.kind !== 'bins' || !(price > 0) || !(grid.origin > 0) || !(grid.step > 0)) return price;
  const factor = Math.log(1 + grid.step);
  return grid.origin * Math.exp(Math.round(Math.log(price / grid.origin) / factor) * factor);
};

/** How many bins a range covers on a bin pool. */
export const binsOf = (grid: Grid, range: PriceRange) =>
  grid.kind === 'bins' ? Math.max(0, Math.round(Math.log(range.high / range.low) / Math.log(1 + grid.step))) : null;

/** A range a percent below and above the price, on the grid. */
export const rangeAround = (grid: Grid, price: number, spec: { below: number; above: number }): PriceRange => {
  const low = snapEdge(grid, price * (1 + spec.below / 100));
  let high = snapEdge(grid, price * (1 + spec.above / 100));
  // On a bin pool both ends can land on one edge; a range holds at least one bin.
  if (grid.kind === 'bins' && high <= low) high = low * (1 + grid.step);
  return { low, high };
};

/**
 * One end of the range moved to `price`, kept apart from the other (`rebuild`: the low edge stays half a percent below
 * the high one), and on the grid.
 */
export const moveEdge = (
  grid: Grid,
  range: PriceRange,
  edge: 'low' | 'high',
  price: number,
  /** The pool price: on a bin pool the range always holds its active bin (as Meteora's does). */
  poolPrice = Number.NaN,
): PriceRange => {
  if (!(price > 0)) return range;
  // A bin pool's range keeps the active bin: Min stops at it from above, Max from below, so a range on one side of the
  // price still starts at it.
  if (grid.kind === 'bins' && poolPrice > 0) {
    const active = binIndexOf(grid, poolPrice);
    price = edge === 'low' ? Math.min(price, binEdge(grid, active)) : Math.max(price, binEdge(grid, active + 1));
  }
  // On a bin pool an edge stops at the widest range a deposit takes (`BIN_WARNING.most`), however far it is dragged,
  // typed or stepped; a range short of it is the user's, warned of on the quote when it spans many bins.
  const most = grid.kind === 'bins' ? (1 + grid.step) ** BIN_WARNING.most : Number.POSITIVE_INFINITY;
  if (edge === 'low') {
    const low = snapEdge(grid, Math.max(Math.min(price, range.high * 0.995), range.high / most));
    return { low: low < range.high ? low : range.low, high: range.high };
  }
  const high = snapEdge(grid, Math.min(Math.max(price, range.low * 1.005), range.low * most));
  return { low: range.low, high: high > range.low ? high : range.high };
};

/** A range of a bin pool held to the widest a deposit takes: past it, that many bins around the price. */
export const withinBins = (grid: Grid, range: PriceRange, price: number): PriceRange => {
  const bins = binsOf(grid, range);
  if (grid.kind !== 'bins' || bins === null || bins <= BIN_WARNING.most || !(price > 0)) return range;
  return binRange(grid, price, BIN_WARNING.most, 'both');
};

/** One step of an edge: one bin of a bin pool, one percent of the price elsewhere. */
export const stepEdge = (
  grid: Grid,
  range: PriceRange,
  edge: 'low' | 'high',
  direction: 1 | -1,
  poolPrice = Number.NaN,
) => {
  const at = range[edge];
  const next = grid.kind === 'bins' ? at * (1 + grid.step) ** direction : at * (1 + direction / 100);
  return moveEdge(grid, range, edge, next, poolPrice);
};

/** Whether a bin pool's range holds the active bin, as a position must; any other range always does. */
export const holdsActiveBin = (grid: Grid, range: PriceRange, price: number) => {
  if (grid.kind !== 'bins' || !(price > 0)) return true;
  const active = binIndexOf(grid, price);
  const { from, to } = rangeBins(grid, range);
  return from <= active && to > active;
};

/** The signed distance of a price from the pool price, in percent. */
export const percentOf = (value: number, price: number) => (price > 0 ? (value / price - 1) * 100 : 0);

/** A price as the decimal string the API takes: fourteen significant places, never in exponent form. */
export const priceText = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) return '';
  const places = Math.min(20, Math.max(2, 14 - Math.floor(Math.log10(value))));
  const text = value.toFixed(places);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
};

/** A shape a bin pool deposit starts from: every strategy but the user's own. */
export type ShapePreset = Exclude<ZapStrategy, 'custom'>;
/**
 * The shape of a bin pool deposit (the "Shape it" of Meteora's DLMM Pro): a preset, and the bins
 * the user painted over it, by their index from the grid's origin. A painted bin keeps its height while the range
 * moves; a bin never painted takes the preset's.
 */
export type BinShape = {
  preset: ShapePreset;
  painted: Readonly<Record<number, number>>;
  /**
   * The part of the deposit's value the user wants in the quote token, or null for the shape's own (the token mix is
   * the user's to set). It lowers the bins of one side of the price until the split is that, so Spot stands at two
   * levels, Curve leans to one side and slopes away, Bid-ask the other way round.
   */
  mix: number | null;
};
/** The cells of a bin in the shape grid: a bin takes from none to this many. */
export const SHAPE_ROWS = 8;

/**
 * The share of a bin pool deposit one bin takes under a strategy, before it is scaled, as the liquidity book pools
 * spread it (Meteora DLMM, PancakeSwap Infinity bins; `INFERRED` from their interfaces until their SDKs are read):
 * Spot the same in every bin, Curve most at the price and less towards the ends, Bid-ask least at the price and most
 * at the ends. `distance` is how far the bin is from the price, from 0 at it to 1 at the farther end of its side.
 */
const strategyWeight = (strategy: ShapePreset, distance: number) => {
  const far = Math.min(1, Math.max(0, distance));
  return strategy === 'spot' ? 1 : strategy === 'curve' ? 1 - 0.8 * far : 0.2 + 0.8 * far;
};

/** The cells a preset gives a bin, in fractions of a cell: Spot six of the eight, so it can be painted up as well. */
const presetCells = (preset: ShapePreset, distance: number) =>
  preset === 'spot' ? 6 : SHAPE_ROWS * strategyWeight(preset, distance);
/** A cell in the weights a quote is sent: whole numbers up to 96, as the API takes 0 to 99. */
const WEIGHT_PER_CELL = 12;

/** The bins of a range on a bin grid, by index from the origin: from `from` up to, not with, `to`. */
export const rangeBins = (grid: BinGrid, range: PriceRange) => {
  const factor = Math.log(1 + grid.step);
  return {
    from: Math.round(Math.log(range.low / grid.origin) / factor),
    to: Math.round(Math.log(range.high / grid.origin) / factor),
  };
};

/** The part of a bin below the price, which holds the quote token: all of it, none, or the bin of the price's share. */
const quotePart = (grid: BinGrid, index: number, price: number) => {
  const low = binEdge(grid, index);
  const high = low * (1 + grid.step);
  return high <= price ? 1 : low >= price ? 0 : Math.log(price / low) / Math.log(high / low);
};

/**
 * The cells of each bin of the range, lowest bin first, in fractions of a cell, the weights a quote is sent for them,
 * and whether the user's own painting is in it. A painted bin takes its own cells, any other the preset's by how far
 * it is from the price (the price, or the nearer end of a range on one side of it, is distance 0, the farther end of
 * that side 1). With a mix, the bins wholly on the side that has too much are lowered by one factor until the split is
 * the mix; a range on one side of the price holds one token whatever the mix.
 */
export const shapeCells = (grid: BinGrid, range: PriceRange, price: number, shape: BinShape) => {
  const { from, to } = rangeBins(grid, range);
  const factor = Math.log(1 + grid.step);
  const anchor = Math.min(range.high, Math.max(range.low, price));
  let custom = false;
  const raw = Array.from({ length: Math.max(0, to - from) }, (_, offset) => {
    const painted = shape.painted[from + offset];
    if (painted !== undefined) {
      custom = true;
      return painted;
    }
    const middle = grid.origin * Math.exp((from + offset + 0.5) * factor);
    const end = middle < anchor ? range.low : range.high;
    const reach = Math.abs(Math.log(end / anchor));
    return presetCells(shape.preset, reach > 0 ? Math.abs(Math.log(middle / anchor)) / reach : 0);
  });
  const parts = raw.map((_, offset) => quotePart(grid, from + offset, price));
  let levels = raw;
  if (shape.mix !== null) {
    // The quote and base value of the bins wholly on each side, and of the bin of the price, which is never scaled.
    let quote = 0;
    let base = 0;
    let middleQuote = 0;
    let middleBase = 0;
    raw.forEach((cells, offset) => {
      const part = parts[offset] ?? 0;
      if (part === 1) quote += cells;
      else if (part === 0) base += cells;
      else {
        middleQuote += cells * part;
        middleBase += cells * (1 - part);
      }
    });
    const want = Math.min(1, Math.max(0, shape.mix));
    const all = quote + base + middleQuote + middleBase;
    const now = all > 0 ? (quote + middleQuote) / all : want;
    if (quote > 0 && base > 0 && Math.abs(now - want) > 1e-6) {
      // Lower the quote side: (f q + mq) / (f q + mq + b + mb) = want; or the base side, the same way round.
      const lowerQuote = want < now;
      const scale = lowerQuote
        ? (want * (middleQuote + base + middleBase) - middleQuote) / (quote * (1 - want))
        : ((1 - want) * (quote + middleQuote + middleBase) - middleBase) / (base * want);
      const by = Math.min(1, Math.max(0, scale));
      levels = raw.map((cells, offset) => {
        const part = parts[offset] ?? 0;
        return (lowerQuote ? part === 1 : part === 0) ? cells * by : cells;
      });
    }
  }
  const weights = levels.map((cells) => Math.round(cells * WEIGHT_PER_CELL));
  return { from, levels, weights, custom };
};

/** The shape of a bin pool deposit over the bins of its range, as `shapeCells` works it out. */
export type Shaped = ReturnType<typeof shapeCells>;

/**
 * The part of a deposit's value in the quote token, in the range the user chose (it follows the
 * range and never moves it). On a bin pool each bin of the range takes its cells of the shape, the bins below the
 * price hold the quote token, those above it the base token, and the bin at the price both, split where the price
 * stands in it. Elsewhere it is the curve's share (`quoteShareOf`).
 */
export const shareInRange = (grid: Grid, range: PriceRange, price: number, cells: readonly number[] | null) => {
  if (grid.kind !== 'bins' || !(grid.origin > 0) || !(grid.step > 0) || !cells) return quoteShareOf(range, price);
  if (!(range.high > range.low) || !(price > 0)) return 0.5;
  const { from } = rangeBins(grid, range);
  let quote = 0;
  let base = 0;
  cells.forEach((weight, offset) => {
    const part = quotePart(grid, from + offset, price);
    quote += weight * part;
    base += weight * (1 - part);
  });
  return quote + base > 0 ? quote / (quote + base) : 0.5;
};

type BinGrid = Extract<Grid, { kind: 'bins' }>;

/** The bin a price stands in, by its index from the grid's origin: the active bin, at the pool price. */
export const binIndexOf = (grid: BinGrid, price: number) =>
  Math.floor(Math.log(price / grid.origin) / Math.log(1 + grid.step));

/** The low edge of a bin, by its index. */
export const binEdge = (grid: BinGrid, index: number) => grid.origin * (1 + grid.step) ** index;

/**
 * A range of `count` bins at the price, as a liquidity book places it: centred on the active bin
 * (`both`), or from the active bin down (`down`, the quote token but for the bin of the price) or up from it (`up`, the
 * base token but for it). Every one holds the active bin, as a position must.
 */
const binRange = (grid: BinGrid, price: number, count: number, side: Side): PriceRange => {
  const active = binIndexOf(grid, price);
  const bins = Math.max(1, Math.round(count));
  const low = side === 'down' ? active - bins + 1 : side === 'up' ? active : active - Math.floor((bins - 1) / 2);
  return { low: binEdge(grid, low), high: binEdge(grid, low + bins) };
};

/**
 * A preset of the settings on a bin pool (the presets of the settings, as every pool has them):
 * `below` and `above` percent of the price in whole bins, the active bin always held. A preset wider than a deposit
 * takes (`BIN_WARNING.most`) is narrowed to it, on the preset's own side of the price: one below the price stays below, one above stays
 * above, one around it stays centred. `narrowed` says it was.
 */
export const presetBins = (grid: BinGrid, price: number, below: number, above: number) => {
  const active = binIndexOf(grid, price);
  const factor = Math.log(1 + grid.step);
  const down = Math.min(0, Math.round(Math.log(1 + below / 100) / factor));
  const up = Math.max(0, Math.round(Math.log(1 + above / 100) / factor));
  const count = up - down + 1;
  if (count <= BIN_WARNING.most)
    return { range: { low: binEdge(grid, active + down), high: binEdge(grid, active + up + 1) }, narrowed: false };
  const side: Side = up === 0 ? 'down' : down === 0 ? 'up' : 'both';
  return { range: binRange(grid, price, BIN_WARNING.most, side), narrowed: true };
};
