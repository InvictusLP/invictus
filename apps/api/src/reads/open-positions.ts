import { readFileSync } from 'node:fs';
import type { PrivateClient } from '../auth/db.ts';
import { AppError } from '../http/problem.ts';

const sqlOf = (name: string) => readFileSync(new URL(`../../rust/src/public_v1/${name}.sql`, import.meta.url), 'utf8');

/** The wallet `w` a holding `h` is shown under: its own, or the one its address was added again as. None once removed. */
export const HOLDING_WALLET = sqlOf('position_wallet');
const CHECK = sqlOf('position_check').replace('{wallet}', HOLDING_WALLET);

/** Leaves out a holding `h` that cannot be confirmed; only in the `sql` of `checkedPositions`. */
export const CONFIRMED = 'h.position_id <> ALL ((SELECT withheld FROM guard)::bigint[])';

/**
 * The rows of `sql` with how many open positions in `scope` cannot be confirmed yet, both from one snapshot: their
 * stored rows are missing or contradict each other. The read is unavailable only when two rows may be one position or
 * two, so not even a count is sure.
 */
export async function checkedPositions<T extends Record<string, unknown>>(
  client: PrivateClient,
  sql: string,
  params: unknown[],
  scope = 'TRUE',
): Promise<{ rows: T[]; pending: number }> {
  const { rows } = await client.query<T & { ambiguous: boolean; pending: number; present: boolean | null }>(
    `WITH guard AS MATERIALIZED (${CHECK.replace('{scope}', scope)})
     SELECT guard.ambiguous, guard.pending, result.* FROM guard
     LEFT JOIN LATERAL (SELECT r.*, true AS present FROM (${sql}) r WHERE NOT guard.ambiguous) result ON true`,
    params,
  );
  const [first] = rows;
  if (!first || first.ambiguous) throw new AppError(503, 'unavailable', 'Data unavailable');
  return { rows: rows.filter((row) => row.present), pending: first.pending };
}
