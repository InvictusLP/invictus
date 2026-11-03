import { CANDLE_INTERVAL_SECONDS, type CandleInterval } from '@invictus/contracts';
import { compareRatios } from '@invictus/core';
import { bucketStart } from './buckets.ts';
import type { Range } from './coverage.ts';
import type { Ohlc } from './fold.ts';

/** A third party's bar: quote prices only, so it carries no volume, trades or USD value. */
export type ProviderBar = Readonly<{ time: number; quote: Ohlc }>;
export type Rejection = 'not-aligned' | 'inconsistent' | 'inside-own-coverage';

const negative = (r: Ohlc['open']) => r.numerator < 0n;
const consistent = ({ open, high, low, close }: Ohlc) =>
  !negative(low) &&
  compareRatios(low, open) <= 0 &&
  compareRatios(low, close) <= 0 &&
  compareRatios(high, open) >= 0 &&
  compareRatios(high, close) >= 0;

/**
 * The provider bars that may be stored: bars of the basis `provider` sit only before the pool's own swap coverage,
 * never in it, and never off the interval's grid. `own` is the pool's swap coverage, sorted. Every refusal is
 * returned with its reason. O(bars).
 */
export function acceptProviderBars(bars: readonly ProviderBar[], interval: CandleInterval, own: readonly Range[]) {
  const ownStart = own[0]?.from ?? Number.POSITIVE_INFINITY;
  const length = CANDLE_INTERVAL_SECONDS[interval];
  const accepted: ProviderBar[] = [];
  const rejected: { bar: ProviderBar; reason: Rejection }[] = [];
  for (const bar of bars) {
    const reason: Rejection | undefined =
      bar.time !== bucketStart(bar.time, interval)
        ? 'not-aligned'
        : !consistent(bar.quote)
          ? 'inconsistent'
          : bar.time + length > ownStart
            ? 'inside-own-coverage'
            : undefined;
    if (reason) rejected.push({ bar, reason });
    else accepted.push(bar);
  }
  return { accepted, rejected };
}
