import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type Signups = Readonly<{
  /** Accounts by status, all time. */
  byStatus: readonly Readonly<{ status: string; count: number }>[];
  /** Accounts created on each UTC day of the window, oldest first; a day with none is a measured zero. */
  perDay: readonly Readonly<{ day: string; count: number }>[];
}>;

/** Accounts by status and sign-ups per UTC day for the `days` days ending today: two reads of two columns, no identity. */
export const readSignups = async (db: Kysely<DB>, now: Date, days: number): Promise<Signups> => {
  const status = await sql<{ status: string; count: string }>`
    SELECT status, count(*) AS count FROM users.principals GROUP BY status ORDER BY status`.execute(db);
  const perDay = await sql<{ day: string; count: string }>`
    WITH days AS (
      SELECT d::date AS day
      FROM generate_series((${now}::timestamptz AT TIME ZONE 'UTC')::date - (${days}::int - 1),
        (${now}::timestamptz AT TIME ZONE 'UTC')::date, interval '1 day') AS d)
    SELECT to_char(days.day, 'YYYY-MM-DD') AS day, count(p.created_at) AS count
    FROM days LEFT JOIN users.principals p
      ON p.created_at >= days.day::timestamp AT TIME ZONE 'UTC'
      AND p.created_at < (days.day + 1)::timestamp AT TIME ZONE 'UTC'
    GROUP BY days.day ORDER BY days.day`.execute(db);
  return {
    byStatus: status.rows.map((row) => ({ status: row.status, count: Number(row.count) })),
    perDay: perDay.rows.map((row) => ({ day: row.day, count: Number(row.count) })),
  };
};
