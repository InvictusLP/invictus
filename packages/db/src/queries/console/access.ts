import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;

export class AccessError extends Error {
  readonly code: 'not_found';
  constructor(code: AccessError['code']) {
    super(code);
    this.name = 'AccessError';
    this.code = code;
  }
}

export type InvitationRow = Readonly<{
  id: string;
  createdBy: string;
  expiresAt: Date | null;
  usedAt: Date | null;
  revokedAt: Date | null;
}>;

/** The latest-expiring invitations first (the table keeps no creation time), at most `limit`. The id is the hex of the code's hash: the code itself is never stored. */
export const listInvitations = async (db: Kysely<DB>, limit: number): Promise<InvitationRow[]> => {
  const { rows } = await sql<{
    id: string;
    created_by: string;
    expires_at: Date | null;
    used_at: Date | null;
    revoked_at: Date | null;
  }>`
    SELECT encode(code_hash, 'hex') AS id, created_by, expires_at, used_at, revoked_at
    FROM users.invitations ORDER BY expires_at DESC NULLS FIRST, code_hash LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    createdBy: row.created_by,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    revokedAt: row.revoked_at,
  }));
};

/** Stores an invitation by the hash of its code. Operator or admin. Returns its id. */
export const createInvitation = (
  db: Kysely<DB>,
  actor: Actor,
  invitation: Readonly<{ codeHash: Buffer; expiresAt: Date; reason: string }>,
): Promise<string> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql<{ id: string }>`
      INSERT INTO users.invitations (code_hash, created_by, expires_at)
      VALUES (${invitation.codeHash}, ${actor.actorId}, ${invitation.expiresAt})
      RETURNING encode(code_hash, 'hex') AS id`.execute(trx);
    const id = rows[0]?.id ?? '';
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'invitation_create',
      subject: id,
      details: { reason: invitation.reason },
      ip: actor.ip,
    });
    return id;
  });

/** Revokes an invitation nobody has used yet. Operator or admin. A used, revoked or unknown one is `not_found`. */
export const revokeInvitation = (db: Kysely<DB>, actor: Actor, id: string, reason: string): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql`
      UPDATE users.invitations SET revoked_at = now()
      WHERE code_hash = decode(${id}, 'hex') AND used_by IS NULL AND revoked_at IS NULL RETURNING 1`.execute(trx);
    if (rows.length === 0) throw new AccessError('not_found');
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'invitation_revoke',
      subject: id,
      details: { reason },
      ip: actor.ip,
    });
  });

export type AccessRule = Readonly<{
  id: string;
  effect: 'allow' | 'ban';
  subjectKind: 'principal' | 'identity' | 'address';
  subject: string;
  reason: string | null;
  createdBy: string;
  createdAt: Date;
  revokedAt: Date | null;
}>;

/** The newest rules first, at most `limit`, revoked ones included. */
export const listAccessRules = async (db: Kysely<DB>, limit: number): Promise<AccessRule[]> => {
  const { rows } = await sql<{
    id: string;
    effect: AccessRule['effect'];
    subject_kind: AccessRule['subjectKind'];
    subject: string;
    reason: string | null;
    created_by: string;
    created_at: Date;
    revoked_at: Date | null;
  }>`
    SELECT id, effect, subject_kind, subject, reason, created_by, created_at, revoked_at
    FROM users.access_rules ORDER BY created_at DESC, id DESC LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    effect: row.effect,
    subjectKind: row.subject_kind,
    subject: row.subject,
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }));
};

/** Adds an allow or a ban; the api's sign-in reads it at once. Admin only: a rule decides who may sign in. */
export const addAccessRule = (
  db: Kysely<DB>,
  actor: Actor,
  rule: Readonly<Pick<AccessRule, 'effect' | 'subjectKind' | 'subject'> & { reason: string }>,
): Promise<string> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const { rows } = await sql<{ id: string }>`
      INSERT INTO users.access_rules (effect, subject_kind, subject, reason, created_by)
      VALUES (${rule.effect}, ${rule.subjectKind}, ${rule.subject}, ${rule.reason}, ${actor.actorId})
      RETURNING id`.execute(trx);
    const id = rows[0]?.id ?? '';
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'access_rule_add',
      subject: id,
      details: { effect: rule.effect, kind: rule.subjectKind, subject: rule.subject, reason: rule.reason },
      ip: actor.ip,
    });
    return id;
  });

/** Revokes a rule that is in force. Admin only. A revoked or unknown one is `not_found`. */
export const revokeAccessRule = (db: Kysely<DB>, actor: Actor, id: string, reason: string): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const { rows } = await sql<{ effect: string; subject_kind: string; subject: string }>`
      UPDATE users.access_rules SET revoked_at = now()
      WHERE id = ${id} AND revoked_at IS NULL RETURNING effect, subject_kind, subject`.execute(trx);
    const row = rows[0];
    if (!row) throw new AccessError('not_found');
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'access_rule_revoke',
      subject: id,
      details: { effect: row.effect, kind: row.subject_kind, subject: row.subject, reason },
      ip: actor.ip,
    });
  });
