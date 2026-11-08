import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type FeeKind = 'swap' | 'platform' | 'performance';

/** What a maintainer set for one account: no fee at all, or its own rate in parts per billion. */
export type FeeOverride = Readonly<{ exempt: true } | { exempt: false; rateBillionths: bigint }>;

// Read path of the charge: the live override of one kind at an instant. Live: not removed, started, not yet ended. The
// latest start wins, then the latest id, so two overlapping rows still give one answer. One indexed read.
/** The account's override of `kind` at `at`, or undefined when there is none and the schedule applies. */
export const readFeeOverride = async (
  db: Kysely<DB>,
  principalId: string,
  kind: FeeKind,
  at: Date,
): Promise<FeeOverride | undefined> => {
  const { rows } = await sql<{ rate: string | null }>`
    SELECT rate_billionths::text AS rate FROM execution.fee_exemptions
    WHERE principal_id = ${principalId} AND fee_kind = ${kind} AND removed_at IS NULL
      AND starts_at <= ${at} AND (ends_at IS NULL OR ends_at > ${at})
    ORDER BY starts_at DESC, id DESC LIMIT 1`.execute(db);
  const row = rows[0];
  if (!row) return undefined;
  return row.rate === null ? { exempt: true } : { exempt: false, rateBillionths: BigInt(row.rate) };
};
