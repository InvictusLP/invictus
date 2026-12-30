import { readFileSync } from 'node:fs';
import type { PrivateClient } from '../auth/db.ts';
import { AppError } from '../http/problem.ts';

const conflicts = readFileSync(new URL('../../rust/src/public_v1/position_conflicts.sql', import.meta.url), 'utf8');

export async function checkedPositions<T extends Record<string, unknown>>(
  client: PrivateClient,
  sql: string,
  params: unknown[],
  scope = 'TRUE',
) {
  const { rows } = await client.query<T & { refused: boolean; present: boolean | null }>(
    `WITH guard AS MATERIALIZED (SELECT EXISTS (${conflicts.replace('{scope}', scope)}) AS refused)
     SELECT guard.refused, result.* FROM guard
     LEFT JOIN LATERAL (SELECT r.*, true AS present FROM (${sql}) r WHERE NOT guard.refused) result ON true`,
    params,
  );
  if (rows[0]?.refused) throw new AppError(503, 'unavailable', 'Data unavailable');
  return rows.filter((row) => row.present);
}
