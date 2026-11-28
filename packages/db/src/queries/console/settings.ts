import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

/** A refusal of a setting change the caller can name. */
export class SettingError extends Error {
  readonly code: 'stale';
  constructor(code: SettingError['code']) {
    super(code);
    this.name = 'SettingError';
    this.code = code;
  }
}

export type SettingRow = Readonly<{ key: string; value: unknown; revision: bigint; updatedAt: Date }>;
export type SettingChange = Readonly<{
  revision: bigint;
  value: unknown;
  changedBy: string;
  changedAt: Date;
  reason: string;
  rollbackOf: bigint | null;
}>;

/** Every setting with its revision, for the console to list and diff. */
export const listSettings = async (db: Kysely<DB>): Promise<SettingRow[]> => {
  const { rows } = await sql<{ key: string; value: unknown; revision: string; updated_at: Date }>`
    SELECT key, value, revision, updated_at FROM system.settings ORDER BY key`.execute(db);
  return rows.map((row) => ({
    key: row.key,
    value: row.value,
    revision: BigInt(row.revision),
    updatedAt: row.updated_at,
  }));
};

/** The last `limit` changes of one setting, newest first. */
export const settingHistory = async (db: Kysely<DB>, key: string, limit: number): Promise<SettingChange[]> => {
  const { rows } = await sql<{
    revision: string;
    value: unknown;
    changed_by: string;
    changed_at: Date;
    reason: string;
    rollback_of: string | null;
  }>`
    SELECT revision, value, changed_by, changed_at, reason, rollback_of FROM system.settings_history
    WHERE key = ${key} ORDER BY revision DESC LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    revision: BigInt(row.revision),
    value: row.value,
    changedBy: row.changed_by,
    changedAt: row.changed_at,
    reason: row.reason,
    rollbackOf: row.rollback_of === null ? null : BigInt(row.rollback_of),
  }));
};

/** The value a setting had at a revision; null when that revision was never recorded. */
export const settingAt = async (db: Kysely<DB>, key: string, revision: bigint): Promise<{ value: unknown } | null> => {
  const { rows } = await sql<{ value: unknown }>`
    SELECT value FROM system.settings_history WHERE key = ${key} AND revision = ${revision}`.execute(db);
  return rows[0] ? { value: rows[0].value } : null;
};

/**
 * Changes one setting, only when its revision is still `expected` (0 for one never written; a change made meanwhile
 * makes this one stale), and
 * records the new value in the history and the act in the audit log, in one transaction. Admin only. `rollbackOf`
 * names the revision a rollback restored. Returns the new revision.
 */
export const changeSetting = (
  db: Kysely<DB>,
  actor: Readonly<{ actorId: string; ip: string }>,
  change: Readonly<{ key: string; value: unknown; expected: bigint; reason: string; rollbackOf?: bigint }>,
): Promise<bigint> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    // A setting never written has revision 0 (its default); the first change inserts it as revision 1.
    const value = JSON.stringify(change.value);
    const { rows } =
      change.expected === 0n
        ? await sql<{ revision: string }>`
            INSERT INTO system.settings (key, value, revision, updated_by)
            VALUES (${change.key}, ${value}::jsonb, 1, ${actor.actorId})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, revision = 1,
              updated_by = EXCLUDED.updated_by, updated_at = now()
              WHERE system.settings.revision = 0
            RETURNING revision`.execute(trx)
        : await sql<{ revision: string }>`
            UPDATE system.settings SET value = ${value}::jsonb, revision = revision + 1,
              updated_by = ${actor.actorId}, updated_at = now()
            WHERE key = ${change.key} AND revision = ${change.expected} RETURNING revision`.execute(trx);
    const row = rows[0];
    if (!row) throw new SettingError('stale');
    await sql`
      INSERT INTO system.settings_history (key, revision, value, changed_by, reason, rollback_of)
      VALUES (${change.key}, ${row.revision}, ${JSON.stringify(change.value)}::jsonb, ${actor.actorId},
        ${change.reason}, ${change.rollbackOf ?? null})`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: change.rollbackOf === undefined ? 'setting_change' : 'setting_rollback',
      subject: change.key,
      details: { revision: Number(row.revision) },
      ip: actor.ip,
    });
    return BigInt(row.revision);
  });
