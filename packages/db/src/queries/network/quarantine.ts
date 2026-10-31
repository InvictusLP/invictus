import { type Insertable, type Kysely, sql } from 'kysely';
import type { DB, Quarantine } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer keeps an event it cannot decode and goes on with the batch. The key is the event's identity,
// so a retry finds its row (primary key (chain_no, key)) and writes nothing.
export const quarantineEvents = async (
  db: Kysely<DB>,
  rows: readonly Pick<Insertable<Quarantine>, 'chain_no' | 'key' | 'reason' | 'raw' | 'receipt_confirmed'>[],
): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO network.quarantine (chain_no, key, reason, raw, receipt_confirmed)
    SELECT chain_no, key, reason, raw, coalesce(receipt_confirmed, false)
    FROM jsonb_populate_recordset(NULL::network.quarantine, ${toRecords(rows)}::jsonb)
    ON CONFLICT (chain_no, key) DO NOTHING`.execute(db);
};
