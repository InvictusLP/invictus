import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';

export type SanctionedRow = Readonly<{ vm: 'evm' | 'svm'; address: Buffer; entry: string }>;

// Write path: the worker replaces the list with the day's copy in one transaction. An address keeps one row, stamped
// with the day it was last on the list; an address absent from the list goes. The same list written again leaves the
// same rows, and a different list on the same day replaces the first.
export const replaceSanctioned = async (
  db: Kysely<DB>,
  rows: readonly SanctionedRow[],
  refreshedAt: Date,
): Promise<void> => {
  if (rows.length === 0) throw new RangeError('an empty list would unlist every address');
  await db.transaction().execute(async (trx) => {
    const listed = sql`jsonb_to_recordset(${toRecords(rows)}::jsonb) AS x(vm text, address bytea, entry text)`;
    await sql`
      INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at)
      SELECT vm, address, entry, ${refreshedAt}::timestamptz
      FROM ${listed}
      ON CONFLICT (vm, address) DO UPDATE SET list_entry = excluded.list_entry, refreshed_at = excluded.refreshed_at
      WHERE compliance.sanctioned_addresses.refreshed_at <= excluded.refreshed_at`.execute(trx);
    // An address absent from this list goes, whatever its stamp: a second list on the same day replaces the first.
    await sql`
      DELETE FROM compliance.sanctioned_addresses s WHERE NOT EXISTS (
        SELECT 1 FROM ${listed} WHERE x.vm = s.vm AND x.address = s.address)`.execute(trx);
  });
};
