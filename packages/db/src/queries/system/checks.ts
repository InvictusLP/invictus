import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type Mismatch = Readonly<{ subject: string; field: string; stored: string | null; onchain: string | null }>;

// Write path: the worker records one verification pass of one deployment: a summary row, and a row per field that
// differed, in one statement so a pass is never half written. Append-only.
export const insertCheck = async (
  db: Kysely<DB>,
  check: Readonly<{ deployment_id: number; name: string; at_block: string; checked: number }>,
  mismatches: readonly Mismatch[],
): Promise<void> => {
  await sql`
    WITH c AS (
      INSERT INTO system.checks (deployment_id, name, at_block, checked, mismatches)
      VALUES (${check.deployment_id}, ${check.name}, ${check.at_block}, ${check.checked}, ${mismatches.length})
      RETURNING id)
    INSERT INTO system.check_mismatches (check_id, subject, field, stored, onchain)
    SELECT c.id, m.subject, m.field, m.stored, m.onchain
    FROM c, jsonb_to_recordset(${JSON.stringify(mismatches)}::jsonb)
      AS m(subject text, field text, stored text, onchain text)`.execute(db);
};
