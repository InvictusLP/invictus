import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;
export type TraderStatus = 'listed' | 'paused' | 'delisted';

export class TraderError extends Error {
  readonly code: 'not_found' | 'unchanged';
  constructor(code: TraderError['code']) {
    super(code);
    this.name = 'TraderError';
    this.code = code;
  }
}

export type TraderRow = Readonly<{
  principalId: string;
  alias: string | null;
  status: TraderStatus;
  statusReason: string | null;
  copyable: boolean;
  listedAt: Date;
}>;

/** Traders, newest listed first, optionally of one status; `after` is the last row of the previous page (keyset). */
export const listTraders = async (
  db: Kysely<DB>,
  query: Readonly<{
    status: TraderStatus | null;
    limit: number;
    after: { listedAt: Date; principalId: string } | null;
  }>,
): Promise<TraderRow[]> => {
  const { rows } = await sql<{
    principal_id: string;
    alias: string | null;
    status: TraderStatus;
    status_reason: string | null;
    copyable: boolean;
    listed_at: Date;
  }>`
    SELECT principal_id, alias, status, status_reason, copyable, listed_at FROM social.traders
    WHERE (${query.status}::text IS NULL OR status = ${query.status})
      AND (${query.after?.listedAt ?? null}::timestamptz IS NULL
        OR (listed_at, principal_id) < (${query.after?.listedAt ?? null}::timestamptz, ${query.after?.principalId ?? null}::uuid))
    ORDER BY listed_at DESC, principal_id DESC LIMIT ${query.limit}`.execute(db);
  return rows.map((row) => ({
    principalId: row.principal_id,
    alias: row.alias,
    status: row.status,
    statusReason: row.status_reason,
    copyable: row.copyable,
    listedAt: row.listed_at,
  }));
};

/**
 * Moves a trader to `listed`, `paused` or `delisted` with a reason. Pausing and delisting take a trader out of view, so
 * an operator may; listing one again shows it, so only an admin may. The table keeps its reason for a delisting only
 * (a check ties the two), so every reason also goes in the audit record with the status it replaced.
 */
export const setTraderStatus = (
  db: Kysely<DB>,
  actor: Actor,
  change: Readonly<{ principalId: string; status: TraderStatus; reason: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, change.status === 'listed' ? 'admin' : 'operator');
    const { rows } = await sql<{ status: TraderStatus }>`
      SELECT status FROM social.traders WHERE principal_id = ${change.principalId} FOR UPDATE`.execute(trx);
    const held = rows[0];
    if (!held) throw new TraderError('not_found');
    if (held.status === change.status) throw new TraderError('unchanged');
    await sql`
      UPDATE social.traders SET status = ${change.status},
        status_reason = ${change.status === 'delisted' ? change.reason : null}
      WHERE principal_id = ${change.principalId}`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'trader_status',
      subject: change.principalId,
      details: { before: held.status, after: change.status, reason: change.reason },
      ip: actor.ip,
    });
  });
