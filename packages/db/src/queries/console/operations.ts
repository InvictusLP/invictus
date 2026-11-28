import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type StuckOperation = Readonly<{
  publicId: string;
  kind: string;
  chainNo: number | null;
  status: 'submitted' | 'pending';
  createdAt: Date;
  updatedAt: Date;
}>;

/**
 * Operations still `submitted` or `pending` that last changed before `before`, oldest first, at most `limit`: one read
 * of the partial index. Only what the console role may see: no account, request or review.
 */
export const listStuckOperations = async (db: Kysely<DB>, before: Date, limit: number): Promise<StuckOperation[]> => {
  const { rows } = await sql<{
    public_id: string;
    kind: string;
    chain_no: number | null;
    status: StuckOperation['status'];
    created_at: Date;
    updated_at: Date;
  }>`
    SELECT public_id, kind, chain_no, status, created_at, updated_at FROM execution.operations
    WHERE status IN ('submitted', 'pending') AND updated_at < ${before}
    ORDER BY updated_at, public_id LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    publicId: row.public_id,
    kind: row.kind,
    chainNo: row.chain_no,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
};
