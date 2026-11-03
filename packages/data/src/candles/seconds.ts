import { type CandleSwap, foldSwaps } from './fold.ts';

/** The one-second candles of a pool's swaps, the base the 5s, 15s and 30s candles derive from. */
export const secondCandles = (swaps: readonly CandleSwap[]) => foldSwaps(swaps, '1s');
