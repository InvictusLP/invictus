import type { CandleSwap } from '@invictus/data';
import { type DB, writeHistory } from '@invictus/db';
import type { Kysely } from 'kysely';
import { swapCandleRows } from '../swap-candles.ts';

const DAY = 86_400;

/**
 * Stores the history of whole days of a pool, built from the swaps its logs held in them: the candles at every stored
 * resolution and the days as coverage. Every swap must lie in the range, or the candles would not be those of whole
 * buckets. A day without a swap is covered with no candle: it had no trades. Provider bars in the range are replaced.
 */
export async function storeHistory(options: {
  db: Kysely<DB>;
  poolId: string;
  from: number;
  to: number;
  swaps: readonly CandleSwap[];
}): Promise<{ written: number }> {
  const { db, poolId, from, to, swaps } = options;
  if (from >= to || from % DAY !== 0 || to % DAY !== 0) throw new RangeError('the range must cover whole UTC days');
  if (swaps.some((swap) => swap.time < from || swap.time >= to)) throw new RangeError('a swap lies outside the range');
  const candles = swapCandleRows(poolId, swaps);
  await writeHistory(db, { poolId, from: new Date(from * 1000), to: new Date(to * 1000), candles });
  return { written: candles.length };
}
