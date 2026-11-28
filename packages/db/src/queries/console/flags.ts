import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

export type DeploymentFlag = Readonly<{
  deploymentId: number;
  slug: string;
  chainNo: number;
  action: string | null;
  enabled: boolean | null;
  cycleRef: string | null;
  setAt: Date | null;
}>;

/** Every deployment with each flag set on it (one row per flag, one row with no action when none is set). */
export const listFlags = async (db: Kysely<DB>): Promise<DeploymentFlag[]> => {
  const { rows } = await sql<{
    deployment_id: number;
    slug: string;
    chain_no: number;
    action: string | null;
    enabled: boolean | null;
    cycle_ref: string | null;
    set_at: Date | null;
  }>`
    SELECT d.deployment_id, d.slug, d.chain_no, f.action, f.enabled, f.cycle_ref, f.set_at
    FROM dex.deployments d LEFT JOIN execution.action_flags f ON f.deployment_id = d.deployment_id
    ORDER BY d.chain_no, d.slug, f.action`.execute(db);
  return rows.map((row) => ({
    deploymentId: row.deployment_id,
    slug: row.slug,
    chainNo: row.chain_no,
    action: row.action,
    enabled: row.enabled,
    cycleRef: row.cycle_ref,
    setAt: row.set_at,
  }));
};

type Actor = Readonly<{ actorId: string; ip: string }>;

/**
 * Turns an action on or off for a deployment. Operator or admin. Turning on names the recorded cycle that proves it
 * (`cycleRef`); turning off keeps the cycle it had. A deployment with no flag row has the action off.
 */
export const setFlag = (
  db: Kysely<DB>,
  actor: Actor,
  flag: Readonly<{ deploymentId: number; action: string; enabled: boolean; cycleRef?: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql<{ enabled: boolean }>`
      SELECT enabled FROM execution.action_flags
      WHERE deployment_id = ${flag.deploymentId} AND action = ${flag.action} FOR UPDATE`.execute(trx);
    await sql`
      INSERT INTO execution.action_flags AS f (deployment_id, action, enabled, cycle_ref, set_by)
      VALUES (${flag.deploymentId}, ${flag.action}, ${flag.enabled}, ${flag.cycleRef ?? 'none'}, ${actor.actorId})
      ON CONFLICT (deployment_id, action) DO UPDATE SET enabled = EXCLUDED.enabled,
        cycle_ref = CASE WHEN EXCLUDED.enabled THEN EXCLUDED.cycle_ref ELSE f.cycle_ref END,
        set_by = EXCLUDED.set_by, set_at = now()`.execute(trx);
    const held = rows[0];
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'flag_set',
      subject: `${flag.deploymentId}:${flag.action}`,
      details: {
        before: held === undefined ? 'unset' : held.enabled ? 'on' : 'off',
        after: flag.enabled ? 'on' : 'off',
      },
      ip: actor.ip,
    });
  });

/** The emergency stop: every action that is on goes off, at once. Operator or admin. Returns how many went off. */
export const stopAllFlags = (db: Kysely<DB>, actor: Actor): Promise<number> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { numAffectedRows } = await sql`
      UPDATE execution.action_flags SET enabled = false, set_by = ${actor.actorId}, set_at = now()
      WHERE enabled`.execute(trx);
    const count = Number(numAffectedRows ?? 0n);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'flags_stop_all',
      details: { count },
      ip: actor.ip,
    });
    return count;
  });
