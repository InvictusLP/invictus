import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;
export type HookReview = 'unchecked' | 'allowed' | 'blocked';

export class HookError extends Error {
  readonly code: 'not_found';
  constructor(code: HookError['code']) {
    super(code);
    this.name = 'HookError';
    this.code = code;
  }
}

export type HookRow = Readonly<{
  id: number;
  deployment: string;
  chainNo: number;
  address: string;
  permissions: number;
  returnsDelta: boolean;
  review: HookReview;
  note: string | null;
  reviewedAt: Date | null;
}>;

/** Hooks in `review` state (every state when none is named), unchecked ones first, at most `limit`. */
export const listHooks = async (db: Kysely<DB>, review: HookReview | null, limit: number): Promise<HookRow[]> => {
  const { rows } = await sql<{
    hook_id: string;
    slug: string;
    chain_no: number;
    address: string;
    permissions: number;
    returns_delta: boolean;
    review: HookReview;
    note: string | null;
    reviewed_at: Date | null;
  }>`
    SELECT h.hook_id, d.slug, d.chain_no, encode(h.address, 'hex') AS address, h.permissions, h.returns_delta,
      h.review, h.findings ->> 'note' AS note, h.reviewed_at
    FROM dex.hooks h JOIN dex.deployments d USING (deployment_id)
    WHERE ${review}::text IS NULL OR h.review = ${review}
    ORDER BY (h.review = 'unchecked') DESC, h.hook_id LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    id: Number(row.hook_id),
    deployment: row.slug,
    chainNo: row.chain_no,
    address: row.address,
    permissions: row.permissions,
    returnsDelta: row.returns_delta,
    review: row.review,
    note: row.note,
    reviewedAt: row.reviewed_at,
  }));
};

/**
 * Records the review of a hook with the reason. Blocking is for an operator or an admin; allowing, which lets pools
 * that use the hook count, is for an admin. A hook that is not there is `not_found`. The reviewed state is kept with
 * the reason in the hook's findings, and the change is audited with the state it replaced.
 */
export const reviewHook = (
  db: Kysely<DB>,
  actor: Actor,
  change: Readonly<{ hookId: number; review: 'allowed' | 'blocked'; reason: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, change.review === 'allowed' ? 'admin' : 'operator');
    const { rows } = await sql<{ review: HookReview }>`
      SELECT review FROM dex.hooks WHERE hook_id = ${change.hookId} FOR UPDATE`.execute(trx);
    const held = rows[0];
    if (!held) throw new HookError('not_found');
    await sql`
      UPDATE dex.hooks SET review = ${change.review}, reviewed_at = now(),
        findings = jsonb_build_object('note', ${change.reason}::text, 'by', ${actor.actorId}::text)
      WHERE hook_id = ${change.hookId}`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'hook_review',
      subject: String(change.hookId),
      details: { before: held.review, after: change.review, reason: change.reason },
      ip: actor.ip,
    });
  });
