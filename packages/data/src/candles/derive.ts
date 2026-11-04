import type { CandleInterval } from '@invictus/contracts';
import { bucketStart } from './buckets.ts';
import { type Candle, mergeCandles } from './fold.ts';

/** Intervals computed from a finer stored one; every other interval is stored. */
export const DERIVED_FROM = {
  '5s': '1s',
  '15s': '1s',
  '30s': '1s',
  '4h': '1h',
} as const satisfies Partial<Record<CandleInterval, CandleInterval>>;
export type DerivedInterval = keyof typeof DERIVED_FROM;

export type TimedCandle = Readonly<{ time: number; candle: Candle }>;

/**
 * The candles of a derived interval from the candles of its base interval, exactly what a direct fold of the swaps
 * gives. `base` may arrive in any order. O(n).
 */
export function deriveCandles(target: DerivedInterval, base: readonly TimedCandle[]): TimedCandle[] {
  const buckets = new Map<number, Candle>();
  for (const { time, candle } of base) {
    const start = bucketStart(time, target);
    const held = buckets.get(start);
    buckets.set(start, held ? mergeCandles(held, candle) : candle);
  }
  return [...buckets].map(([time, candle]) => ({ time, candle })).sort((a, b) => a.time - b.time);
}
