import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';

export type SanctionedRow = Readonly<{ vm: 'evm' | 'svm'; address: Buffer; entry: string }>;

// Write path: the worker replaces the list with the day's copy in one transaction. An address keeps one row, stamped
// with the day it was last on the list; an address not stamped that day is no longer listed and goes. The same list
// and day written again leaves the same rows.
export const replaceSanctioned = async (
  db: Kysely<DB>,
  rows: readonly SanctionedRow[],
  refreshedAt: Date,
): Promise<void> => {
  if (rows.length === 0) throw new RangeError('an empty list would unlist every address');
  await db.transaction().execute(async (trx) => {
    await sql`
      INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at)
      SELECT vm, address, entry, ${refreshedAt}::timestamptz
      FROM jsonb_to_recordset(${toRecords(rows)}::jsonb) AS x(vm text, address bytea, entry text)
      ON CONFLICT (vm, address) DO UPDATE SET list_entry = excluded.list_entry, refreshed_at = excluded.refreshed_at
      WHERE compliance.sanctioned_addresses.refreshed_at <= excluded.refreshed_at`.execute(trx);
    await sql`DELETE FROM compliance.sanctioned_addresses WHERE refreshed_at < ${refreshedAt}`.execute(trx);
  });
};
