import { CANDLE_INTERVAL_SECONDS, type CandleInterval } from '@invictus/contracts';

/** The start of the UTC bucket that holds `time` (Unix seconds); a day starts at 00:00 UTC. */
export function bucketStart(time: number, interval: CandleInterval): number {
  if (!Number.isSafeInteger(time) || time < 0) throw new RangeError('time must be a non-negative integer');
  const length = CANDLE_INTERVAL_SECONDS[interval];
  return time - (time % length);
}
