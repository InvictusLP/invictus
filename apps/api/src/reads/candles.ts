import {
  CANDLE_INTERVAL_SECONDS,
  type CandleInterval,
  type CandlePage,
  type Candle as WireCandle,
} from '@invictus/contracts';
import { addRatios, createRatio, divideRatios, formatRatio, parseRatio, type Ratio } from '@invictus/core';
import {
  type CandleSwap,
  DERIVED_FROM,
  type DerivedInterval,
  deriveCandles,
  foldSwaps,
  type NullableCandle,
  type Range,
  subtractRanges,
  type TimedCandle,
} from '@invictus/data';
import { missing } from './figure.ts';

/** One stored candle row; numbers are exact decimal text and `bucket` is Unix seconds. */
export type StoredCandle = {
  bucket: number;
  basis: 'swap' | 'provider';
  coverage: 'complete' | 'partial';
  open: string;
  high: string;
  low: string;
  close: string;
  volume0: string | null;
  volume1: string | null;
  volume_usd: string | null;
  token0_open_usd: string | null;
  token0_high_usd: string | null;
  token0_low_usd: string | null;
  token0_close_usd: string | null;
  token1_open_usd: string | null;
  token1_high_usd: string | null;
  token1_low_usd: string | null;
  token1_close_usd: string | null;
  usd_coverage: 'complete' | 'partial' | 'none';
  trades: number | null;
};

/** The interval whose stored rows a page of `interval` is read from. */
export const storedInterval = (interval: CandleInterval): CandleInterval =>
  interval in DERIVED_FROM ? DERIVED_FROM[interval as DerivedInterval] : interval;

/** What a page needs besides the rows: its window, the pool's orientation and the clock. */
export type PageInput = {
  readonly interval: CandleInterval;
  readonly unit: 'quote' | 'usd';
  /** Buckets `[from, to)` of `interval`, aligned to it. */
  readonly from: number;
  readonly to: number;
  /** The candles of the window by bucket start. */
  readonly buckets: ReadonlyMap<number, Bucket>;
  /** Where the writers looked, sorted and disjoint, for `storedInterval(interval)`. */
  readonly ranges: readonly Range[];
  /** The start of the pool's earliest covered bucket, or null when nothing is covered. */
  readonly earliest: number | null;
  /** The pool's base token is its token0, so a stored price (token1 per token0) is already the base's. */
  readonly baseIsToken0: boolean;
  readonly subject: { base: string; quote: string };
  readonly now: number;
  /** Decimal places a price or a USD figure is written with, toward zero. */
  readonly places: number;
};

type Sides = { open: Ratio; high: Ratio; low: Ratio; close: Ratio };
export type Bucket = {
  time: number;
  candle: NullableCandle;
  basis: 'swap' | 'provider';
  complete: boolean;
  volumeUsd: Ratio | null;
};

const sides = (row: StoredCandle, token: 'token0' | 'token1'): Sides | null => {
  const [open, high, low, close] = (['open', 'high', 'low', 'close'] as const).map((k) => row[`${token}_${k}_usd`]);
  return open == null || high == null || low == null || close == null
    ? null
    : { open: parseRatio(open), high: parseRatio(high), low: parseRatio(low), close: parseRatio(close) };
};

/** A stored row as a candle. A bucket never overlaps another, so its start stands for the revision that orders them. */
function candleOf(row: StoredCandle): NullableCandle {
  const rev = BigInt(row.bucket);
  const token0 = sides(row, 'token0');
  const token1 = sides(row, 'token1');
  return {
    openRev: rev,
    closeRev: rev,
    quote: {
      open: parseRatio(row.open),
      high: parseRatio(row.high),
      low: parseRatio(row.low),
      close: parseRatio(row.close),
    },
    volume0: row.volume0 === null ? null : BigInt(row.volume0),
    volume1: row.volume1 === null ? null : BigInt(row.volume1),
    trades: row.trades,
    usd: token0 && token1 ? { openRev: rev, closeRev: rev, token0, token1 } : null,
    usdCoverage: row.usd_coverage,
  };
}

const bucketOf = (row: StoredCandle): Bucket => ({
  time: row.bucket,
  candle: candleOf(row),
  basis: row.basis,
  complete: row.coverage === 'complete',
  volumeUsd: row.volume_usd === null ? null : parseRatio(row.volume_usd),
});

/**
 * The buckets of the page. A derived interval folds the buckets of its base: it is complete only when every base
 * bucket is, and each base bucket that has no row lies inside covered time (the writer saw no trade there). Each
 * derived bucket looks its `length / step` base buckets up by time, so the cost is O(rows + buckets × length / step).
 */
export function storedBuckets(
  interval: CandleInterval,
  rows: readonly StoredCandle[],
  ranges: readonly Range[],
): Map<number, Bucket> {
  const stored = new Map(rows.map((row) => [row.bucket, bucketOf(row)]));
  if (!(interval in DERIVED_FROM)) return stored;
  const step = CANDLE_INTERVAL_SECONDS[storedInterval(interval)];
  const count = CANDLE_INTERVAL_SECONDS[interval] / step;
  const timed: TimedCandle<NullableCandle>[] = [...stored.values()].map(({ time, candle }) => ({ time, candle }));
  const out = new Map<number, Bucket>();
  for (const { time, candle } of deriveCandles(interval as DerivedInterval, timed)) {
    const slots = Array.from({ length: count }, (_, i) => time + i * step);
    const parts = slots.flatMap((at) => stored.get(at) ?? []);
    out.set(time, {
      time,
      candle,
      basis: parts.every((part) => part.basis === 'swap') ? 'swap' : 'provider',
      complete:
        parts.every((part) => part.complete) && slots.every((at) => stored.has(at) || covered(ranges, at, at + step)),
      volumeUsd: parts.every((part) => part.volumeUsd !== null)
        ? parts.reduce<Ratio>((sum, part) => addRatios(sum, part.volumeUsd as Ratio), createRatio(0n, 1n))
        : null,
    });
  }
  return out;
}

/** Whether the ranges cover all of `[from, to)`, not only its ends. */
const covered = (ranges: readonly Range[], from: number, to: number) =>
  subtractRanges([{ from, to }], ranges).length === 0;

const ONE = createRatio(1n, 1n);

/** The prices as the base token's in the quote token: inverted when the base is token1. Undefined if one is zero. */
export function oriented(prices: Sides, baseIsToken0: boolean): Sides | undefined {
  if (baseIsToken0) return prices;
  const values = [prices.open, prices.high, prices.low, prices.close];
  if (values.some((value) => value.numerator === 0n)) return undefined;
  const invert = (value: Ratio) => divideRatios(ONE, value);
  return {
    open: invert(prices.open),
    high: invert(prices.low),
    low: invert(prices.high),
    close: invert(prices.close),
  };
}

const MISSING_DATA = { kind: 'missing', coverage: 'missing', reason: 'no-data' } as const;

/**
 * One page of candles of a pool, oldest first: every bucket of the window is an item. A bucket with a stored candle is
 * `traded`; one inside covered time is `no_trades`; any other is `missing`. In US dollars, a bucket whose base token
 * has no USD price is `missing` with `no-usd-price`, never a price made up from the quote token.
 */
export function candlePage(input: PageInput): CandlePage {
  const { interval, unit, from, to, ranges, earliest, baseIsToken0, subject, now, places } = input;
  const length = CANDLE_INTERVAL_SECONDS[interval];
  const held = input.buckets;
  const text = (value: Ratio) => formatRatio(value, places, 'toward-zero');
  const start = earliest === null ? to : Math.max(from, earliest - (earliest % length));

  const traded = (bucket: Bucket): WireCandle => {
    const { candle } = bucket;
    const prices =
      unit === 'quote' ? candle.quote : candle.usd && (baseIsToken0 ? candle.usd.token0 : candle.usd.token1);
    const base = prices ? oriented(prices, unit === 'usd' || baseIsToken0) : undefined;
    const time = bucket.time;
    if (!prices) return { time, kind: 'missing', coverage: 'missing', reason: 'no-usd-price' };
    if (!base) return { time, ...MISSING_DATA };
    return {
      time,
      kind: 'traded',
      coverage:
        // A bucket still open can take more trades, so it is not complete.
        bucket.complete && bucket.time + length <= now && (unit === 'quote' || candle.usdCoverage === 'complete')
          ? 'complete'
          : 'partial',
      basis: bucket.basis,
      open: text(base.open),
      high: text(base.high),
      low: text(base.low),
      close: text(base.close),
      volumeUsd: bucket.volumeUsd
        ? { status: 'exact', value: text(bucket.volumeUsd), observedAt: Math.min(bucket.time + length, now) }
        : missing('no USD value stored for this bucket'),
    };
  };

  const items: WireCandle[] = [];
  for (let time = start; time < to; time += length) {
    const bucket = held.get(time);
    if (bucket) items.push(traded(bucket));
    else if (covered(ranges, time, time + length)) {
      items.push({ time, kind: 'no_trades', coverage: 'complete' });
    } else items.push({ time, ...MISSING_DATA });
  }

  const withRows = [...held.values()].filter((bucket) => bucket.time >= start && bucket.time < to);
  const usdCoverage =
    unit === 'quote'
      ? null
      : withRows.every((bucket) => bucket.candle.usd === null)
        ? 'none'
        : withRows.every((bucket) => bucket.candle.usdCoverage === 'complete')
          ? 'complete'
          : 'partial';
  return {
    interval,
    subject: unit === 'quote' ? subject : { base: subject.base, quote: 'USD' },
    unit,
    usdCoverage,
    items,
    older: earliest !== null && start > earliest ? start : null,
    asOf: now,
  };
}

/**
 * The candles of a pool's swaps for `interval`, in the swap basis with no USD value (a swap has none). A bucket is
 * complete only when the writers' coverage reaches its end: swaps arrive in batches, so a second the coverage has not
 * passed may still lack swaps.
 */
export function swapBuckets(
  swaps: readonly CandleSwap[],
  interval: CandleInterval,
  ranges: readonly Range[],
): Map<number, Bucket> {
  const length = CANDLE_INTERVAL_SECONDS[interval];
  return new Map(
    foldSwaps(swaps, interval).map(({ time, candle }) => [
      time,
      { time, candle, basis: 'swap', complete: covered(ranges, time, time + length), volumeUsd: null },
    ]),
  );
}
