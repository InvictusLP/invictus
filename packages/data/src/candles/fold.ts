import type { CandleInterval } from '@invictus/contracts';
import { compareRatios, type Ratio } from '@invictus/core';
import { bucketStart } from './buckets.ts';
import type { UsdPrices } from './usd-sides.ts';

export type Ohlc = Readonly<{ open: Ratio; high: Ratio; low: Ratio; close: Ratio }>;
/** How many of a bucket's swaps have a USD value. */
export type UsdCoverage = 'complete' | 'partial' | 'none';

/** USD OHLC of both tokens over the swaps that had a USD value; open and close follow those swaps' own revisions. */
export type UsdSides = Readonly<{ openRev: bigint; closeRev: bigint; token0: Ohlc; token1: Ohlc }>;

export type Candle<Amount extends bigint | null = bigint, Trades extends number | null = number> = Readonly<{
  openRev: bigint;
  closeRev: bigint;
  /** Whole token1 per whole token0. */
  quote: Ohlc;
  volume0: Amount;
  volume1: Amount;
  trades: Trades;
  usd: UsdSides | null;
  usdCoverage: UsdCoverage;
}>;

export type CandleSwap = Readonly<{
  /** Position in the chain's order; unique per swap. */
  revision: bigint;
  /** Unix seconds. */
  time: number;
  price: Ratio;
  /** Unsigned amounts in base units. */
  amount0: bigint;
  amount1: bigint;
  /** Null when the swap has no exact quote price. */
  usd: UsdPrices | null;
}>;

const max = (a: Ratio, b: Ratio) => (compareRatios(a, b) >= 0 ? a : b);
const min = (a: Ratio, b: Ratio) => (compareRatios(a, b) <= 0 ? a : b);

const point = (price: Ratio): Ohlc => ({ open: price, high: price, low: price, close: price });

function mergeOhlc(a: Ohlc, aFirst: boolean, b: Ohlc, aLast: boolean): Ohlc {
  return {
    open: (aFirst ? a : b).open,
    high: max(a.high, b.high),
    low: min(a.low, b.low),
    close: (aLast ? a : b).close,
  };
}

function mergeUsd(a: UsdSides | null, b: UsdSides | null): UsdSides | null {
  if (!a || !b) return a ?? b;
  const aFirst = a.openRev <= b.openRev;
  const aLast = a.closeRev >= b.closeRev;
  return {
    openRev: aFirst ? a.openRev : b.openRev,
    closeRev: aLast ? a.closeRev : b.closeRev,
    token0: mergeOhlc(a.token0, aFirst, b.token0, aLast),
    token1: mergeOhlc(a.token1, aFirst, b.token1, aLast),
  };
}

/** Equal coverage stays; any mix is partial. Associative and commutative. */
const mergeCoverage = (a: UsdCoverage, b: UsdCoverage): UsdCoverage => (a === b ? a : 'partial');

export function candleOf(swap: CandleSwap): Candle {
  if (swap.amount0 < 0n || swap.amount1 < 0n) throw new RangeError('swap amounts are unsigned');
  return {
    openRev: swap.revision,
    closeRev: swap.revision,
    quote: point(swap.price),
    volume0: swap.amount0,
    volume1: swap.amount1,
    trades: 1,
    usd: swap.usd && {
      openRev: swap.revision,
      closeRev: swap.revision,
      token0: point(swap.usd.token0),
      token1: point(swap.usd.token1),
    },
    usdCoverage: swap.usd ? 'complete' : 'none',
  };
}

export type NullableCandle = Candle<bigint | null, number | null>;

/**
 * Joins two candles of the same bucket: open from the lower revision, close from the higher, high and low by value,
 * volumes and trades add (or stay null when either input is unavailable). Associative and commutative, so batches
 * fold in any order and grouping. Not idempotent: merge only candles of rows that were newly inserted.
 */
export function mergeCandles(a: Candle, b: Candle): Candle;
export function mergeCandles(a: NullableCandle, b: NullableCandle): NullableCandle;
export function mergeCandles(a: NullableCandle, b: NullableCandle): NullableCandle {
  const aFirst = a.openRev <= b.openRev;
  const aLast = a.closeRev >= b.closeRev;
  return {
    openRev: aFirst ? a.openRev : b.openRev,
    closeRev: aLast ? a.closeRev : b.closeRev,
    quote: mergeOhlc(a.quote, aFirst, b.quote, aLast),
    volume0: a.volume0 === null || b.volume0 === null ? null : a.volume0 + b.volume0,
    volume1: a.volume1 === null || b.volume1 === null ? null : a.volume1 + b.volume1,
    trades: a.trades === null || b.trades === null ? null : a.trades + b.trades,
    usd: mergeUsd(a.usd, b.usd),
    usdCoverage: mergeCoverage(a.usdCoverage, b.usdCoverage),
  };
}

/** The candles of swaps for one interval, keyed by bucket start, oldest first. O(swaps). */
export function foldSwaps(swaps: readonly CandleSwap[], interval: CandleInterval): { time: number; candle: Candle }[] {
  const buckets = new Map<number, Candle>();
  for (const swap of swaps) {
    const time = bucketStart(swap.time, interval);
    const candle = candleOf(swap);
    const held = buckets.get(time);
    buckets.set(time, held ? mergeCandles(held, candle) : candle);
  }
  return [...buckets].map(([time, candle]) => ({ time, candle })).sort((a, b) => a.time - b.time);
}
