import { CANDLE_INTERVAL_SECONDS, type CandleInterval } from '@invictus/contracts';
import type { CoverageSpan, SwapRow } from '@invictus/db';

const RESOLUTIONS = ['1m', '5m', '15m', '30m', '1h', '1d'] as const satisfies readonly CandleInterval[];

/**
 * What a batch lets the indexer claim it has seen whole, per pool and resolution: every bucket before the one the
 * pool's last new swap is in, which cannot take another swap of what was seen. Where the claim starts is the store's
 * business (it knows the pool's oldest swap). O(swaps + pools).
 */
export function coverageSpans(inserted: readonly SwapRow[]): CoverageSpan[] {
  const last = new Map<string, number>();
  for (const swap of inserted) {
    const time = Math.floor(swap.block_time.getTime() / 1000);
    last.set(String(swap.pool_id), Math.max(last.get(String(swap.pool_id)) ?? time, time));
  }
  return [...last].flatMap(([poolId, time]) =>
    RESOLUTIONS.map((resolution) => {
      const seconds = CANDLE_INTERVAL_SECONDS[resolution];
      return { poolId, resolution, seconds, endsAt: new Date(Math.floor(time / seconds) * seconds * 1000) };
    }),
  );
}
