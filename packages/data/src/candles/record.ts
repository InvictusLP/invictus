import type { CandleInterval } from '@invictus/contracts';
import { formatRatio, type Ratio } from '@invictus/core';
import type { Candle } from './fold.ts';

/** A price is stored with this many decimals, rounded away from zero so a positive price is never stored as zero. */
const PRICE_DECIMALS = 36;
export const priceText = (price: Ratio): string => formatRatio(price, PRICE_DECIMALS, 'away-from-zero');

/** The row a candle folded from our own swaps is stored as: USD sides are absent, not zero. */
export type SwapCandleRecord = Readonly<{
  pool_id: string;
  resolution: CandleInterval;
  bucket: Date;
  basis: 'swap';
  coverage: 'complete';
  open: string;
  high: string;
  low: string;
  close: string;
  volume0: string;
  volume1: string;
  volume_usd: null;
  usd_coverage: 'none';
  trades: number;
}>;

/**
 * The stored row of a candle folded from every swap of its bucket that the writer saw. A bucket that began before the
 * pool was followed is made partial by the history backfill, which owns that coverage.
 */
export function swapCandleRecord(
  pool: string,
  resolution: CandleInterval,
  bucket: Date,
  candle: Candle,
): SwapCandleRecord {
  const { open, high, low, close } = candle.quote;
  return {
    pool_id: pool,
    resolution,
    bucket,
    basis: 'swap',
    coverage: 'complete',
    open: priceText(open),
    high: priceText(high),
    low: priceText(low),
    close: priceText(close),
    volume0: candle.volume0.toString(),
    volume1: candle.volume1.toString(),
    volume_usd: null,
    usd_coverage: 'none',
    trades: candle.trades,
  };
}
