import { type Insertable, type Kysely, sql } from 'kysely';
import type { DB, Outbox } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: any writer adds its outbox rows in the same transaction as its effect; the worker's dispatcher reads
// them through the partial index on id where dispatched_at is null. The table has no natural key, so a caller derives
// its rows from newly inserted data only: a replay then adds none.
export const insertOutbox = async (
  db: Kysely<DB>,
  rows: readonly Pick<Insertable<Outbox>, 'topic' | 'key' | 'payload' | 'trace'>[],
): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO system.outbox (topic, key, payload, trace)
    SELECT topic, key, payload, trace FROM jsonb_populate_recordset(NULL::system.outbox, ${toRecords(rows)}::jsonb)`.execute(
    db,
  );
};
