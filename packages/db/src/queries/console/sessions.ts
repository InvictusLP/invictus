import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type ConsoleRole = 'viewer' | 'operator' | 'admin';
export type ConsoleMaintainer = Readonly<{
  id: string;
  sessionId: string;
  name: string;
  login: string;
  role: ConsoleRole;
}>;

/**
 * The maintainer whose session this is, and the session marked active at `now`; null when the cookie's hash is
 * unknown, the session was opened from another device or has ended, ran past `absoluteMs` or sat idle past `idleMs`, or
 * the maintainer was removed. One statement, so a refused session is never touched.
 */
export const touchSession = async (
  db: Kysely<DB>,
  key: Readonly<{ tokenHash: Buffer; deviceHash: Buffer }>,
  limits: Readonly<{ now: Date; idleMs: number; absoluteMs: number }>,
): Promise<ConsoleMaintainer | null> => {
  const { rows } = await sql<{ id: string; session_id: string; name: string; login: string; role: ConsoleRole }>`
    UPDATE console.sessions s SET last_active_at = ${limits.now}
    FROM console.maintainers m
    WHERE m.id = s.maintainer_id AND m.removed_at IS NULL
      AND s.token_hash = ${key.tokenHash} AND s.device_hash = ${key.deviceHash} AND s.ended_at IS NULL
      AND s.started_at > ${new Date(limits.now.getTime() - limits.absoluteMs)}
      AND s.last_active_at > ${new Date(limits.now.getTime() - limits.idleMs)}
    RETURNING m.id, s.id AS session_id, m.name, m.login, m.role`.execute(db);
  const row = rows[0];
  return row ? { id: row.id, sessionId: row.session_id, name: row.name, login: row.login, role: row.role } : null;
};

/** Ends a session; true when it was open. */
export const endSession = async (db: Kysely<DB>, sessionId: string, now: Date): Promise<boolean> => {
  const { numAffectedRows } = await sql`
    UPDATE console.sessions SET ended_at = ${now} WHERE id = ${sessionId} AND ended_at IS NULL`.execute(db);
  return numAffectedRows === 1n;
};

/** Lists the maintainer once, as an admin, when no maintainer exists yet: the first one comes from configuration. */
export const seedFirstMaintainer = async (db: Kysely<DB>, login: string): Promise<boolean> => {
  const { numAffectedRows } = await sql`
    INSERT INTO console.maintainers (name, login, role)
    SELECT ${login}, ${login}, 'admin' WHERE NOT EXISTS (SELECT 1 FROM console.maintainers)`.execute(db);
  return numAffectedRows === 1n;
};
