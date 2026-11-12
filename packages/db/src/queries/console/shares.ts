import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;

export class ShareError extends Error {
  readonly code: 'not_found' | 'revoked';
  constructor(code: ShareError['code']) {
    super(code);
    this.name = 'ShareError';
    this.code = code;
  }
}

export type ShareRow = Readonly<{
  id: string;
  publicId: string;
  kind: 'position' | 'period' | 'portfolio' | 'calendar';
  createdAt: Date;
  revokedAt: Date | null;
}>;

/** The share links, newest first by keyset on (created_at, id), at most `limit`; `live` keeps the unrevoked. */
export const listShares = async (
  db: Kysely<DB>,
  query: Readonly<{ live: boolean; limit: number; after: { createdAt: Date; id: string } | null }>,
): Promise<ShareRow[]> => {
  const { rows } = await sql<{
    id: string;
    public_id: string;
    kind: ShareRow['kind'];
    created_at: Date;
    revoked_at: Date | null;
  }>`
    SELECT id, public_id, kind, created_at, revoked_at FROM social.shares
    WHERE (${query.live} IS FALSE OR revoked_at IS NULL)
      AND (${query.after?.createdAt ?? null}::timestamptz IS NULL
        OR (created_at, id) < (${query.after?.createdAt ?? null}::timestamptz, ${query.after?.id ?? null}::uuid))
    ORDER BY created_at DESC, id DESC LIMIT ${query.limit}`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    publicId: row.public_id,
    kind: row.kind,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }));
};

/**
 * Revokes a share link by its public id, with a reason. Operator or admin: taking a link down is the safe direction,
 * and a revoked link is not restored here. An unknown link is `not_found`, one already revoked is `revoked`.
 */
export const revokeShare = (
  db: Kysely<DB>,
  actor: Actor,
  change: Readonly<{ publicId: string; reason: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql<{ revoked_at: Date | null }>`
      SELECT revoked_at FROM social.shares WHERE public_id = ${change.publicId} FOR UPDATE`.execute(trx);
    const held = rows[0];
    if (!held) throw new ShareError('not_found');
    if (held.revoked_at !== null) throw new ShareError('revoked');
    await sql`UPDATE social.shares SET revoked_at = now() WHERE public_id = ${change.publicId}`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'share_revoke',
      subject: change.publicId,
      details: { reason: change.reason },
      ip: actor.ip,
    });
  });
