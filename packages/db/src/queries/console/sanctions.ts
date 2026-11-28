import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type SanctionHit = Readonly<{ listEntry: string; listedOn: Date | null; refreshedAt: Date }>;

/** The list entry for an address, or null when it is not listed. `address` is the 20 or 32 raw bytes. */
export const lookupSanction = async (
  db: Kysely<DB>,
  vm: 'evm' | 'svm',
  address: Buffer,
): Promise<SanctionHit | null> => {
  const { rows } = await sql<{ list_entry: string; listed_on: Date | null; refreshed_at: Date }>`
    SELECT list_entry, listed_on, refreshed_at FROM compliance.sanctioned_addresses
    WHERE vm = ${vm} AND address = ${address}`.execute(db);
  const row = rows[0];
  return row ? { listEntry: row.list_entry, listedOn: row.listed_on, refreshedAt: row.refreshed_at } : null;
};

/** How many addresses the list holds and when it was last refreshed; `refreshedAt` is null for an empty list. */
export const sanctionsSummary = async (db: Kysely<DB>): Promise<{ count: number; refreshedAt: Date | null }> => {
  const { rows } = await sql<{ count: string; refreshed_at: Date | null }>`
    SELECT count(*) AS count, max(refreshed_at) AS refreshed_at FROM compliance.sanctioned_addresses`.execute(db);
  return { count: Number(rows[0]?.count ?? 0), refreshedAt: rows[0]?.refreshed_at ?? null };
};
