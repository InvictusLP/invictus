import { type DB, upsertCandles } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import { candleRows, type Decimals } from '../candles/ingest.ts';

/** Swaps folded per step: bounds what is held in memory however long the pool waited for its decimals. */
const PAGE = 5000;

/**
 * Folds the candles of a pool whose decimals have just become known, from every swap stored for it, in one
 * transaction. A minute is folded from all the swaps stored in it, so the result equals the candles written had the
 * decimals been known from the start, and doing it again changes nothing. Returns the number of swaps folded.
 */
export async function refoldCandles(db: Kysely<DB>, poolId: string, decimals: Decimals): Promise<number> {
  return db.transaction().execute(async (trx) => {
    let folded = 0;
    let after: { block: string; index: number } | undefined;
    for (;;) {
      let query = trx.selectFrom('market.swaps').selectAll().where('pool_id', '=', poolId);
      if (after !== undefined)
        query = query.where((eb) =>
          eb.or([
            eb('block_number', '>', after?.block as string),
            eb.and([eb('block_number', '=', after?.block as string), eb('event_index', '>', after?.index as number)]),
          ]),
        );
      const page = await query.orderBy('block_number').orderBy('event_index').limit(PAGE).execute();
      if (page.length === 0) return folded;
      await upsertCandles(trx, await candleRows(page, trx, () => decimals));
      folded += page.length;
      const last = page[page.length - 1];
      after = { block: String(last?.block_number), index: Number(last?.event_index) };
    }
  });
}

/**
 * The pools among `poolIds` that have swaps whose candles were never folded: the minute of the pool's first swap has no
 * candle, and a fold always starts there. It finds the fold an earlier process left undone when the decimals were
 * filled before this one started. Two index probes per pool.
 */
export async function owedPools(db: Kysely<DB>, poolIds: readonly string[]): Promise<string[]> {
  if (poolIds.length === 0) return [];
  const { rows } = await sql<{ pool_id: string }>`
    SELECT p::text AS pool_id FROM unnest(${poolIds}::bigint[]) AS p, LATERAL (
      SELECT to_timestamp(floor(extract(epoch FROM min(block_time)) / 60) * 60) AS minute
      FROM market.swaps WHERE pool_id = p) first
    WHERE first.minute IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM market.candles_ltf c WHERE c.pool_id = p AND c.resolution = '1m' AND c.bucket = first.minute)`.execute(
    db,
  );
  return rows.map((row) => row.pool_id);
}
