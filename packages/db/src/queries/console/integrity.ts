import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type CheckRow = Readonly<{
  id: number;
  deploymentId: number;
  chainNo: number;
  deployment: string;
  name: string;
  atBlock: bigint;
  checked: number;
  mismatches: number;
  checkedAt: Date;
}>;

export type MismatchRow = Readonly<{
  subject: string;
  field: string;
  stored: string | null;
  onchain: string | null;
}>;

/** The latest check of each deployment and name, those with mismatches first, then newest. */
export const latestChecks = async (db: Kysely<DB>): Promise<CheckRow[]> => {
  const { rows } = await sql<{
    id: string;
    deployment_id: number;
    chain_no: number;
    slug: string;
    name: string;
    at_block: string;
    checked: number;
    mismatches: number;
    checked_at: Date;
  }>`
    SELECT * FROM (
      SELECT DISTINCT ON (k.deployment_id, k.name) k.id, k.deployment_id, d.chain_no, d.slug, k.name, k.at_block,
        k.checked, k.mismatches, k.checked_at
      FROM system.checks k JOIN dex.deployments d USING (deployment_id)
      ORDER BY k.deployment_id, k.name, k.id DESC
    ) latest
    ORDER BY (mismatches > 0) DESC, checked_at DESC, id DESC`.execute(db);
  return rows.map((row) => ({
    id: Number(row.id),
    deploymentId: row.deployment_id,
    chainNo: row.chain_no,
    deployment: row.slug,
    name: row.name,
    atBlock: BigInt(row.at_block),
    checked: row.checked,
    mismatches: row.mismatches,
    checkedAt: row.checked_at,
  }));
};

/** What one check found differs, at most `limit`, in the order it was written. */
export const checkMismatches = async (db: Kysely<DB>, checkId: number, limit: number): Promise<MismatchRow[]> => {
  const { rows } = await sql<MismatchRow>`
    SELECT subject, field, stored, onchain FROM system.check_mismatches
    WHERE check_id = ${checkId} ORDER BY id LIMIT ${limit}`.execute(db);
  return rows;
};
