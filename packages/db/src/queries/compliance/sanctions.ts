import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';

export type SanctionedRow = Readonly<{ vm: 'evm' | 'svm'; address: Buffer; entry: string }>;

// Write path: the worker replaces the list with a fresh copy in one transaction, serialised by an advisory lock. The
// copy carries the time it was read (`observedAt`), which stamps each address it holds; a copy older than the stamp of
// anything stored is stale (a slower, earlier read that finished last) and is refused whole, so it can neither delete
// what a newer list added nor add what a newer list removed. An address absent from the copy goes. The same copy
// written again leaves the same addresses and entries.
export const replaceSanctioned = async (
  db: Kysely<DB>,
  rows: readonly SanctionedRow[],
  observedAt: Date,
): Promise<boolean> => {
  if (rows.length === 0) throw new RangeError('an empty list would unlist every address');
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('compliance.sanctioned_addresses'))`.execute(trx);
    const { rows: newest } = await sql<{ stamp: Date | null }>`
      SELECT max(refreshed_at) AS stamp FROM compliance.sanctioned_addresses`.execute(trx);
    const stamp = newest[0]?.stamp;
    if (stamp && stamp > observedAt) return false;
    const listed = sql`jsonb_to_recordset(${toRecords(rows)}::jsonb) AS x(vm text, address bytea, entry text)`;
    await sql`
      INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at)
      SELECT vm, address, entry, ${observedAt}::timestamptz
      FROM ${listed}
      ON CONFLICT (vm, address) DO UPDATE SET list_entry = excluded.list_entry, refreshed_at = excluded.refreshed_at`.execute(
      trx,
    );
    await sql`
      DELETE FROM compliance.sanctioned_addresses s WHERE NOT EXISTS (
        SELECT 1 FROM ${listed} WHERE x.vm = s.vm AND x.address = s.address)`.execute(trx);
    return true;
  });
};
