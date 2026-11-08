import type pg from 'pg';

export type Maintainer = Readonly<{ id: string; name: string; login: string }>;

/** The maintainer who signs in on the private network as `login`, or null when none is listed or it was removed. */
export const findMaintainer = async (pool: pg.Pool, login: string): Promise<Maintainer | null> => {
  const { rows } = await pool.query<{ id: string; name: string }>(
    'select id, name from console.maintainers where tailnet_login = $1 and removed_at is null',
    [login],
  );
  const row = rows[0];
  return row ? { id: row.id, name: row.name, login } : null;
};
