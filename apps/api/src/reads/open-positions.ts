import { readFileSync } from 'node:fs';
import type { PrivateClient } from '../auth/db.ts';
import { AppError } from '../http/problem.ts';

const sqlOf = (name: string) => readFileSync(new URL(`../../rust/src/public_v1/${name}.sql`, import.meta.url), 'utf8');

const incomplete = (position: string) => sqlOf('position_incomplete').replace('{position}', position);
const CHECK = sqlOf('position_check').replace('{incomplete}', incomplete('pos.position_id'));

/** False for a holding `h` whose required data is not stored yet: it is counted, and left out of every row and sum. */
export const COMPLETE = `NOT ${incomplete('h.position_id')}`;

/**
 * The rows of `sql` with how many open positions in `scope` are still being read, both from one snapshot. Two stored
 * rows that contradict each other make the whole read unavailable.
 */
export async function checkedPositions<T extends Record<string, unknown>>(
  client: PrivateClient,
  sql: string,
  params: unknown[],
  scope = 'TRUE',
): Promise<{ rows: T[]; pending: number }> {
  const { rows } = await client.query<T & { contradictory: boolean; pending: number; present: boolean | null }>(
    `WITH guard AS MATERIALIZED (${CHECK.replace('{scope}', scope)})
     SELECT guard.contradictory, guard.pending, result.* FROM guard
     LEFT JOIN LATERAL (SELECT r.*, true AS present FROM (${sql}) r WHERE NOT guard.contradictory) result ON true`,
    params,
  );
  const [first] = rows;
  if (!first || first.contradictory) throw new AppError(503, 'unavailable', 'Data unavailable');
  return { rows: rows.filter((row) => row.present), pending: first.pending };
}
