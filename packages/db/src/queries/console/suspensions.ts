import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;

export class SuspensionError extends Error {
  readonly code: 'not_found' | 'decided';
  constructor(code: SuspensionError['code']) {
    super(code);
    this.name = 'SuspensionError';
    this.code = code;
  }
}

export type SuspensionRow = Readonly<{
  id: string;
  principalId: string;
  reason: string;
  openedAt: Date;
  decision: 'lifted' | 'upheld' | null;
  decidedAt: Date | null;
}>;

/**
 * Suspensions, undecided first, then the newest; `after` is the last row of the previous page (keyset, so a page costs
 * one indexed read however deep). `open` keeps only the undecided. At most `limit` rows.
 */
export const listSuspensions = async (
  db: Kysely<DB>,
  query: Readonly<{ open: boolean; limit: number; after: { openedAt: Date; id: string } | null }>,
): Promise<SuspensionRow[]> => {
  const { rows } = await sql<{
    id: string;
    principal_id: string;
    reason: string;
    opened_at: Date;
    decision: SuspensionRow['decision'];
    decided_at: Date | null;
  }>`
    SELECT id, principal_id, reason, opened_at, decision, decided_at FROM compliance.suspensions
    WHERE (${query.open} IS FALSE OR decision IS NULL)
      AND (${query.after?.openedAt ?? null}::timestamptz IS NULL
        OR (opened_at, id) < (${query.after?.openedAt ?? null}::timestamptz, ${query.after?.id ?? null}::uuid))
    ORDER BY opened_at DESC, id DESC LIMIT ${query.limit}`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    principalId: row.principal_id,
    reason: row.reason,
    openedAt: row.opened_at,
    decision: row.decision,
    decidedAt: row.decided_at,
  }));
};

/**
 * Decides an open suspension once, with a reason. Upholding keeps the account out, so an operator may; lifting lets it
 * in again, so only an admin may. A suspension that is not there is `not_found`, one already decided is `decided`.
 */
export const decideSuspension = (
  db: Kysely<DB>,
  actor: Actor,
  change: Readonly<{ id: string; decision: 'lifted' | 'upheld'; reason: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, change.decision === 'lifted' ? 'admin' : 'operator');
    const { rows } = await sql<{ decision: string | null; principal_id: string }>`
      SELECT decision, principal_id FROM compliance.suspensions WHERE id = ${change.id} FOR UPDATE`.execute(trx);
    const held = rows[0];
    if (!held) throw new SuspensionError('not_found');
    if (held.decision !== null) throw new SuspensionError('decided');
    await sql`
      UPDATE compliance.suspensions SET decision = ${change.decision}, decided_by = ${actor.actorId}, decided_at = now()
      WHERE id = ${change.id}`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'suspension_decide',
      subject: change.id,
      details: { principal: held.principal_id, before: 'open', after: change.decision, reason: change.reason },
      ip: actor.ip,
    });
  });
