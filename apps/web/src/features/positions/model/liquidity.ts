import type { OpenPosition } from '@/internal/schemas/private';
import { shownNumber } from '@/lib/measured';
import { isFullRange, priceOf, rangeOf } from './read';

// How a position's range is drawn as bars, the same way for every kind of pool (DESIGN.md 7, Positions). Its shape on
// the pool's depth is a column of its own (`shapeOf`, owner 2026-10-23).
//
// - a bin pool (Meteora and Ramses DLMM, PancakeSwap LBAMM) gets one bar for each real bin of the range, from its
//   bin step, as many as 72; past that, neighbouring bins share a bar;
// - a tick pool (Uniswap v3 and v4, Slipstream, CLMM, CLAMM) has too many ticks to draw, so its range is cut into
//   56 equal slices of price;
// - a pool with no price grid (v2, CPMM) holds liquidity across every price: 56 bars, half of them in each token.
//
// Each bar says how much of it is held in the quote token, 0 to 1. Every bar below the price is all quote token and
// every bar above it all base token, and the bar the price is in holds both, in the part of it the price has
// crossed: the active bin of a bin pool, the current tick of a tick pool.

const MOST_BINS = 72;
const SLICES = 56;
/** Out of range: the room left beyond the price, in widths of the range, so the price is never at the very end. */
const MARGIN = 0.08;
/** Out of range: the most of the field the stretch between the range and the price may take. */
const MOST_GAP = 0.4;

export type Liquidity = {
  /**
   * The bars, low price to high. A bar of the range says the part of it held in the quote token, 0 to 1. Out of
   * range, bars that are not the user's fill the stretch between the range and the price, at the same width.
   */
  bars: { quote: number; inside: boolean }[];
  /** Where the price is across the bars, 0 to 1. */
  at: number;
  /** Where the user's range starts and ends across the bars, 0 to 1. */
  start: number;
  end: number;
  /** Which side of the range the price is on when it is outside it. */
  outside: 'below' | 'above' | null;
  /** How far the price is past the edge it left by, in percent of that edge; null inside the range. */
  distance: number | null;
  /** True for liquidity across every price. */
  full: boolean;
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The position's range and the price in it, or null while the range or the price is not known. */
export const liquidityOf = (position: OpenPosition): Liquidity | null => {
  if (isFullRange(position))
    return {
      bars: Array.from({ length: SLICES }, (_, index) => ({ quote: index < SLICES / 2 ? 1 : 0, inside: true })),
      at: 0.5,
      start: 0,
      end: 1,
      outside: null,
      distance: null,
      full: true,
    };
  const edges = rangeOf(position);
  const price = priceOf(position);
  if (edges === null || price === null) return null;
  const { low, high } = edges;
  const { spacing } = position.pool;
  const count =
    spacing?.kind === 'bin-step' && low > 0
      ? clamp(Math.round(Math.log(high / low) / Math.log(1 + spacing.value / 10_000)), 1, MOST_BINS)
      : SLICES;
  const crossed = (price - low) / (high - low);
  const range = Array.from({ length: count }, (_, index) => ({
    quote: clamp(crossed * count - index, 0, 1),
    inside: true,
  }));
  if (crossed >= 0 && crossed <= 1)
    return { bars: range, at: crossed, start: 0, end: 1, outside: null, distance: null, full: false };

  // Outside the range the field grows towards the price, in proportion: the stretch between the range and the price
  // is drawn at the scale of the range, up to two fifths of the field, and the price stands just inside its end.
  // As the price moves away the range gives up room to the stretch, and as it comes back the stretch shrinks.
  const below = crossed < 0;
  const gap = below ? -crossed : crossed - 1;
  const share = Math.min((gap + MARGIN) / (1 + gap + MARGIN), MOST_GAP);
  const extra = Math.max(2, Math.round((count * share) / (1 - share)));
  const stretch = extra / (count + extra);
  // Where the price is in the stretch, from its far end, as it would be at scale.
  const fromEnd = stretch * (MARGIN / (gap + MARGIN));
  const others = Array.from({ length: extra }, () => ({ quote: below ? 0 : 1, inside: false }));
  return {
    bars: below ? [...others, ...range] : [...range, ...others],
    at: below ? fromEnd : 1 - fromEnd,
    start: below ? stretch : 0,
    end: below ? 1 : 1 - stretch,
    outside: below ? 'below' : 'above',
    distance: below ? ((low - price) / low) * 100 : ((price - high) / high) * 100,
    full: false,
  };
};

export type Shape = {
  /** The bars of the range, low price to high: the pool's depth and the position's own, each 0 to 1 of its fullest. */
  bars: { pool: number; mine: number; quote: number }[];
  /** How the liquidity is spread: a bin pool's strategy, even on a tick pool, or across every price. */
  kind: 'spot' | 'curve' | 'bid-ask' | 'custom' | 'uniform' | 'full';
};

/**
 * The position's shape on the pool's depth, from the bars the API sends (owner, 2026-10-23): over its range, the pool's
 * liquidity in each bar as a part of the fullest, and the position's own as a part of its fullest. A bar below the
 * price holds the quote token, one above it the base token, and the bar of the price both.
 */
export const shapeOf = (position: OpenPosition): Shape | null => {
  const { grid, strategy, bars } = position.liquidity;
  const kind = grid === 'none' || isFullRange(position) ? 'full' : (strategy ?? 'uniform');
  const now = priceOf(position);
  const depths = bars.map((bar) => shownNumber(bar.poolUsd));
  // A bar whose pool value is not known would be drawn as empty: the shape is then not drawn at all.
  if (now === null || depths.some((depth) => depth === null)) return null;
  const price = Math.log(now);
  const fullest = Math.max(...depths.map((depth) => depth ?? 0), 1e-12);
  return {
    kind,
    bars: bars.map((bar, index) => {
      const [low, high] = [Math.log(Number(bar.low)), Math.log(Number(bar.high))];
      return {
        pool: (depths[index] ?? 0) / fullest,
        mine: Number(bar.mine),
        quote: clamp((price - low) / (high - low), 0, 1),
      };
    }),
  };
};
