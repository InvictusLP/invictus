import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type ScreeningHit = Readonly<{
  id: string;
  vm: 'evm' | 'svm';
  address: Buffer;
  purpose: 'link' | 'import' | 'recipient' | 'periodic';
  checkedAt: Date;
}>;

/**
 * The screenings that matched the list, newest first, by keyset on (checked_at, id): one indexed read however deep.
 * At most `limit` rows. A screening that found nothing is not kept here: only a hit is for a maintainer to see.
 */
export const listScreeningHits = async (
  db: Kysely<DB>,
  query: Readonly<{ limit: number; after: { checkedAt: Date; id: string } | null }>,
): Promise<ScreeningHit[]> => {
  const { rows } = await sql<{
    id: string;
    vm: ScreeningHit['vm'];
    address: Buffer;
    purpose: ScreeningHit['purpose'];
    checked_at: Date;
  }>`
    SELECT id, vm, address, purpose, checked_at FROM compliance.screenings
    WHERE matched
      AND (${query.after?.checkedAt ?? null}::timestamptz IS NULL
        OR (checked_at, id) < (${query.after?.checkedAt ?? null}::timestamptz, ${query.after?.id ?? null}::uuid))
    ORDER BY checked_at DESC, id DESC LIMIT ${query.limit}`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    vm: row.vm,
    address: row.address,
    purpose: row.purpose,
    checkedAt: row.checked_at,
  }));
};
