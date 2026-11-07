import type { CandleInterval } from '@invictus/contracts';
import { type CandleSwap, foldSwaps, swapCandleRecord } from '@invictus/data';

/** The buckets stored for a pool, finest to coarsest. 1s to 30s and 4h are built when read. */
const RESOLUTIONS = ['1m', '5m', '15m', '30m', '1h', '1d'] as const satisfies readonly CandleInterval[];
export const LOWER = new Set<string>(['1m', '5m', '15m', '30m']);

/**
 * The stored candle rows of a pool's swaps at every stored resolution, each folded from the swaps directly, which
 * equals the indexer's joins of finer candles. `keep` drops a bucket the caller does not store. O(swaps × resolutions).
 */
export function swapCandleRows(
  poolId: string,
  swaps: readonly CandleSwap[],
  keep: (resolution: CandleInterval, time: number) => boolean = () => true,
) {
  return RESOLUTIONS.flatMap((resolution) =>
    foldSwaps(swaps, resolution)
      .filter(({ time }) => keep(resolution, time))
      .map(({ time, candle }) => swapCandleRecord(poolId, resolution, new Date(time * 1000), candle)),
  );
}
