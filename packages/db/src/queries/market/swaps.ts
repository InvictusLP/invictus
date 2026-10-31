import { type Insertable, type Kysely, type Selectable, sql } from 'kysely';
import type { DB, Swaps } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer inserts a batch's swaps; the primary key (chain_no, block_time, block_hash, tx_hash,
// event_ordinal) is the event's identity, so a replay inserts nothing. Only the inserted rows come back, and only they
// are folded, which is what keeps a replayed batch from counting twice.
export type SwapRow = Selectable<Swaps>;

export const insertSwaps = async (db: Kysely<DB>, rows: readonly Insertable<Swaps>[]): Promise<SwapRow[]> => {
  if (rows.length === 0) return [];
  const result = await sql<SwapRow>`
    INSERT INTO market.swaps
    SELECT * FROM jsonb_populate_recordset(NULL::market.swaps, ${toRecords(rows)}::jsonb)
    ON CONFLICT DO NOTHING
    RETURNING *`.execute(db);
  return result.rows;
};
