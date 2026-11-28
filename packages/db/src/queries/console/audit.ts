import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

export type AuditFilter = Readonly<{
  actorId?: string;
  action?: string;
  subject?: string;
  /** Inclusive start and exclusive end of the time window; the window is what bounds a read of the chunks. */
  from: Date;
  to: Date;
  /** The row to continue after, newest first: the last row of the previous page. */
  after?: Readonly<{ occurredAt: Date; id: bigint }>;
  limit: number;
}>;

export type AuditRow = Readonly<{
  id: bigint;
  occurredAt: Date;
  actorKind: string;
  actorId: string | null;
  action: string;
  subject: string | null;
  details: unknown;
}>;

/** One page of the audit log, newest first, within the time window. Operator or admin. */
export const readAudit = async (db: Kysely<DB>, viewerId: string, filter: AuditFilter): Promise<AuditRow[]> => {
  await requireRole(db, viewerId, 'operator');
  const after = filter.after ? sql`AND (occurred_at, id) < (${filter.after.occurredAt}, ${filter.after.id})` : sql``;
  const { rows } = await sql<{
    id: string;
    occurred_at: Date;
    actor_kind: string;
    actor_id: string | null;
    action: string;
    subject: string | null;
    details: unknown;
  }>`
    SELECT id, occurred_at, actor_kind, actor_id, action, subject, details FROM audit.log
    WHERE occurred_at >= ${filter.from} AND occurred_at < ${filter.to}
      ${filter.actorId ? sql`AND actor_id = ${filter.actorId}` : sql``}
      ${filter.action ? sql`AND action = ${filter.action}` : sql``}
      ${filter.subject ? sql`AND subject = ${filter.subject}` : sql``}
      ${after}
    ORDER BY occurred_at DESC, id DESC LIMIT ${filter.limit}`.execute(db);
  return rows.map((row) => ({
    id: BigInt(row.id),
    occurredAt: row.occurred_at,
    actorKind: row.actor_kind,
    actorId: row.actor_id,
    action: row.action,
    subject: row.subject,
    details: row.details,
  }));
};

/**
 * Re-computes the hash chain over the newest `last` rows: each row's hash from its content and the hash before it, and
 * each row's `prev_hash` against the row before. Returns how many were checked and the first id that does not hold.
 * Cost: one pass over `last` rows. Operator or admin.
 */
export const verifyAuditChain = async (
  db: Kysely<DB>,
  viewerId: string,
  last: number,
): Promise<Readonly<{ checked: number; firstBad: bigint | null }>> => {
  await requireRole(db, viewerId, 'operator');
  const { rows } = await sql<{ checked: string; first_bad: string | null }>`
    WITH newest AS (SELECT * FROM audit.log ORDER BY id DESC LIMIT ${last}),
    chained AS (SELECT *, lag(hash) OVER (ORDER BY id) AS before_hash FROM newest)
    SELECT count(*) AS checked,
      min(id) FILTER (WHERE hash <> sha256(prev_hash || convert_to(concat_ws('|', (occurred_at AT TIME ZONE 'UTC')::text,
          actor_kind, actor_id::text, action, coalesce(subject, ''), coalesce(details, '{}'::jsonb)::text), 'UTF8'))
        OR (before_hash IS NOT NULL AND prev_hash <> before_hash)) AS first_bad
    FROM chained`.execute(db);
  const row = rows[0];
  return { checked: Number(row?.checked ?? 0), firstBad: row?.first_bad ? BigInt(row.first_bad) : null };
};

/** Records that a maintainer exported rows: how many, never what. */
export const recordAuditExport = (
  db: Kysely<DB>,
  actor: Readonly<{ actorId: string; ip: string }>,
  count: number,
): Promise<void> =>
  recordMaintainerAudit(db, { maintainerId: actor.actorId, action: 'audit_export', details: { count }, ip: actor.ip });
