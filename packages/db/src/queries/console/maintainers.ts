import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { type ConsoleRole, requireRole } from './sessions.ts';

/** A refusal the caller can name: the business rule that stopped the change. */
export class MaintainerError extends Error {
  readonly code: 'exists' | 'not_found' | 'last_admin';
  constructor(code: MaintainerError['code']) {
    super(code);
    this.name = 'MaintainerError';
    this.code = code;
  }
}

export type MaintainerRow = Readonly<{
  id: string;
  name: string;
  login: string;
  role: ConsoleRole;
  passkeys: number;
  sessions: number;
  removedAt: Date | null;
}>;

/** Every maintainer, active first, with what each holds; one query, no per-row reads. */
export const listMaintainers = async (db: Kysely<DB>): Promise<MaintainerRow[]> => {
  const { rows } = await sql<{
    id: string;
    name: string;
    login: string;
    role: ConsoleRole;
    passkeys: string;
    sessions: string;
    removed_at: Date | null;
  }>`
    SELECT m.id, m.name, m.login, m.role, m.removed_at,
      (SELECT count(*) FROM console.passkeys p WHERE p.maintainer_id = m.id AND p.removed_at IS NULL) AS passkeys,
      (SELECT count(*) FROM console.sessions s WHERE s.maintainer_id = m.id AND s.ended_at IS NULL) AS sessions
    FROM console.maintainers m ORDER BY m.removed_at IS NOT NULL, m.login`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    login: row.login,
    role: row.role,
    passkeys: Number(row.passkeys),
    sessions: Number(row.sessions),
    removedAt: row.removed_at,
  }));
};

type Actor = Readonly<{ actorId: string; ip: string }>;

/** Lists a new maintainer with no passkey and an invitation whose code (by hash) lets them enrol one. Admin only. */
export const inviteMaintainer = (
  db: Kysely<DB>,
  actor: Actor,
  invite: Readonly<{ login: string; name: string; role: ConsoleRole; tokenHash: Buffer; expiresAt: Date }>,
): Promise<string> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const { rows } = await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role, added_by)
      VALUES (${invite.name}, ${invite.login}, ${invite.role}, ${actor.actorId})
      ON CONFLICT (login) DO NOTHING RETURNING id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new MaintainerError('exists');
    await sql`
      INSERT INTO console.invitations (maintainer_id, token_hash, invited_by, expires_at)
      VALUES (${id}, ${invite.tokenHash}, ${actor.actorId}, ${invite.expiresAt})`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'maintainer_invite',
      subject: id,
      details: { role: invite.role },
      ip: actor.ip,
    });
    return id;
  });

/** True when `tokenHash` is an unused, unexpired invitation of this maintainer. */
export const invitationHolds = async (
  db: Kysely<DB>,
  tokenHash: Buffer,
  maintainerId: string,
  now: Date,
): Promise<boolean> => {
  const { rows } = await sql`
    SELECT 1 FROM console.invitations
    WHERE token_hash = ${tokenHash} AND maintainer_id = ${maintainerId} AND accepted_at IS NULL AND expires_at > ${now}`.execute(
    db,
  );
  return rows.length === 1;
};

/** Marks the maintainer's open invitations used, once a first passkey is stored. */
export const acceptInvitations = async (db: Kysely<DB>, maintainerId: string, now: Date): Promise<void> => {
  await sql`UPDATE console.invitations SET accepted_at = ${now} WHERE maintainer_id = ${maintainerId} AND accepted_at IS NULL`.execute(
    db,
  );
};

/** Locks the active admins and fails when `target` is the last one and would stop being an admin. */
const keepAnAdmin = async (trx: Kysely<DB>, target: string): Promise<void> => {
  const { rows } = await sql<{ id: string }>`
    SELECT id FROM console.maintainers WHERE role = 'admin' AND removed_at IS NULL FOR UPDATE`.execute(trx);
  if (rows.length === 1 && rows[0]?.id === target) throw new MaintainerError('last_admin');
};

const current = async (trx: Kysely<DB>, id: string) => {
  const { rows } = await sql<{ role: ConsoleRole }>`
    SELECT role FROM console.maintainers WHERE id = ${id} AND removed_at IS NULL FOR UPDATE`.execute(trx);
  if (!rows[0]) throw new MaintainerError('not_found');
  return rows[0].role;
};

/** Changes a maintainer's role. Admin only; the last admin cannot be demoted. The record holds before and after. */
export const changeRole = (db: Kysely<DB>, actor: Actor, targetId: string, role: ConsoleRole): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const before = await current(trx, targetId);
    if (before === 'admin' && role !== 'admin') await keepAnAdmin(trx, targetId);
    await sql`UPDATE console.maintainers SET role = ${role} WHERE id = ${targetId}`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'maintainer_role',
      subject: targetId,
      details: { before, after: role },
      ip: actor.ip,
    });
  });

/** Offboards a maintainer: removed, passkeys removed, sessions ended. Admin only; the last admin stays. */
export const removeMaintainer = (db: Kysely<DB>, actor: Actor, targetId: string, now: Date): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const before = await current(trx, targetId);
    if (before === 'admin') await keepAnAdmin(trx, targetId);
    await sql`UPDATE console.maintainers SET removed_at = ${now} WHERE id = ${targetId}`.execute(trx);
    await sql`UPDATE console.passkeys SET removed_at = ${now} WHERE maintainer_id = ${targetId} AND removed_at IS NULL`.execute(
      trx,
    );
    await sql`UPDATE console.sessions SET ended_at = ${now} WHERE maintainer_id = ${targetId} AND ended_at IS NULL`.execute(
      trx,
    );
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'maintainer_remove',
      subject: targetId,
      details: { role: before },
      ip: actor.ip,
    });
  });
