import { type DB, upsertCandles } from '@invictus/db';
import type { Kysely } from 'kysely';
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
