import { type Insertable, type Kysely, type Selectable, sql } from 'kysely';
import type { DB, Swaps } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer inserts a batch's swaps; the primary key (chain_no, block_time, block_hash, tx_hash,
// event_ordinal) is the event's identity, so a replay inserts nothing. Only the inserted rows come back, and only they
// are folded, which is what keeps a replayed batch from counting twice.
export type SwapRow = Selectable<Swaps>;

export const insertSwaps = async (db: Kysely<DB>, rows: readonly Insertable<Swaps>[]): Promise<SwapRow[]> => {
  if (rows.length === 0) return [];
  // Legacy rows used ordinal zero for every log. Recognise their actual log on replay,
  // while allowing the other logs of that transaction to be repaired independently.
  const result = await sql<SwapRow>`
    INSERT INTO market.swaps
    SELECT incoming.* FROM jsonb_populate_recordset(NULL::market.swaps, ${toRecords(rows)}::jsonb) incoming
    WHERE NOT EXISTS (
      SELECT 1 FROM market.swaps stored
      WHERE stored.chain_no = incoming.chain_no AND stored.block_time = incoming.block_time
        AND stored.block_hash = incoming.block_hash AND stored.tx_hash = incoming.tx_hash
        AND stored.event_ordinal = 0 AND stored.event_index = incoming.event_index
    )
    ON CONFLICT DO NOTHING
    RETURNING *`.execute(db);
  return result.rows;
};
