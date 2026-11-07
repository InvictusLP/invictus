import { createHash } from 'node:crypto';
import type pg from 'pg';
import { recordAudit } from '../audit.ts';
import { AppError } from '../http/problem.ts';
import { addressText } from '../reads/address.ts';

export type OpenRequest = {
  readonly privyUserId: string;
  /** SHA-256 of the cookie value; the cookie itself is never stored. */
  readonly tokenHash: Buffer;
  readonly device: string;
  /** SHA-256 of the cookie this request already carried, which ends with this sign-in. */
  readonly previousHash: Buffer | undefined;
  readonly inviteCode: string | undefined;
  /** True once access is open to everyone. */
  readonly open: boolean;
  /** The caller's address, kept 90 days beside the audit record. */
  readonly ip: string;
};

export type OpenedSession = { readonly principal: string };

/** Wallets read per page while screening a sign-in. */
const WALLET_PAGE = 200;
const REFUSED = new AppError(403, 'account_unavailable', 'This account cannot sign in');
const NEEDS_INVITE = new AppError(403, 'invite_required', 'An invitation is needed to sign in');

/**
 * Opens a session, or refuses without leaving a row: the principal, the session and an invitation's use are all in one
 * transaction that rolls back on a refusal. Refused with 403: an account that is not active, one under an open
 * suspension (not lifted), one tied to a sanctioned address, one an access rule bans, and, while access is closed, one
 * with no allow rule or invitation.
 */
export async function openSession(
  pool: pg.Pool,
  request: OpenRequest,
  beforeRevoke?: () => Promise<void>,
): Promise<OpenedSession> {
  const client = await pool.connect();
  let known: string | undefined;
  try {
    await client.query('BEGIN');
    const opened = await client.query<{ principal_id: string; principal_status: string }>(
      'SELECT principal_id, principal_status FROM users.open_session($1, $2, $3, NULL)',
      [request.privyUserId, request.tokenHash, request.device],
    );
    const row = opened.rows[0];
    if (!row) throw new Error('open_session returned no row');
    const principal = row.principal_id;
    // open_session only inserts principals; an xmin from this transaction disappears on rollback.
    const existing = await client.query(
      'SELECT 1 FROM users.principals WHERE id = $1 AND xmin::text <> pg_current_xact_id()::text',
      [principal],
    );
    if (existing.rowCount) known = principal;
    if (row.principal_status !== 'active') throw REFUSED;
    const held = await client.query(
      'SELECT 1 FROM compliance.suspensions WHERE principal_id = $1 AND decision IS DISTINCT FROM $2 LIMIT 1',
      [principal, 'lifted'],
    );
    if (held.rowCount) throw REFUSED;
    const effects = new Set<'allow' | 'ban'>();
    let subjects: (readonly [string, string])[] = [
      ['principal', principal],
      ['identity', request.privyUserId],
    ];
    // Every active wallet is screened, one page at a time (keyset on id): a watch list has no cap.
    for (let after: string | null = null; ; ) {
      const page: pg.QueryResult<{ id: string; vm: 'evm' | 'svm'; address: Buffer; sanctioned: boolean }> =
        await client.query(
          `SELECT w.id, w.vm, w.address, s.address IS NOT NULL AS sanctioned FROM wallet.wallets w
           LEFT JOIN compliance.sanctioned_addresses s ON s.vm = w.vm AND s.address = w.address
           WHERE w.removed_at IS NULL AND ($1::uuid IS NULL OR w.id > $1) ORDER BY w.id LIMIT $2`,
          [after, WALLET_PAGE],
        );
      if (page.rows.some((wallet) => wallet.sanctioned)) throw REFUSED;
      for (const w of page.rows) {
        subjects.push(['address', addressText(w.vm === 'evm' ? 'eip155:1' : 'solana:mainnet', w.address)]);
      }
      const rules = await client.query<{ effect: 'allow' | 'ban' }>(
        `SELECT DISTINCT effect FROM users.access_rules r
         WHERE r.revoked_at IS NULL AND (r.subject_kind, r.subject) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
        [subjects.map(([kind]) => kind), subjects.map(([, subject]) => subject)],
      );
      for (const rule of rules.rows) effects.add(rule.effect);
      if (effects.has('ban')) throw REFUSED;
      const last = page.rows.at(-1);
      if (!last || page.rows.length < WALLET_PAGE) break;
      after = last.id;
      subjects = [];
    }
    const admitted =
      request.open ||
      effects.has('allow') ||
      (await client.query('SELECT 1 FROM users.invitations WHERE used_by = $1', [principal])).rowCount === 1 ||
      (request.inviteCode !== undefined &&
        (
          await client.query(
            `UPDATE users.invitations SET used_by = $1, used_at = now()
             WHERE code_hash = $2 AND used_by IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
            [principal, createHash('sha256').update(request.inviteCode).digest()],
          )
        ).rowCount === 1);
    if (!admitted) throw NEEDS_INVITE;
    // Admission has succeeded. Tombstone before revoking the row and committing; failure rolls back admission.
    await beforeRevoke?.();
    if (request.previousHash) {
      // The cookie this request carried may belong to another account than the one signing in. `resume_session` finds
      // its owner and applies that principal under row-level security for the rest of this transaction, so the update
      // reaches the row; it answers nothing for a session already ended or unknown. The audit actor remains the
      // principal signing in.
      const carried = await client.query<{ principal_id: string }>(
        'SELECT principal_id FROM users.resume_session($1)',
        [request.previousHash],
      );
      if (carried.rows[0]) {
        await client.query(
          'UPDATE users.sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
          [request.previousHash],
        );
        await recordAudit(client, {
          action: 'session_revoke',
          principal,
          subject: carried.rows[0].principal_id,
          ip: request.ip,
        });
      }
    }
    await recordAudit(client, { action: 'sign_in', principal, details: { method: 'privy' }, ip: request.ip });
    await client.query('COMMIT');
    return { principal };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    // A refusal leaves no row, so its record is written on its own once the transaction is gone.
    if (error === REFUSED || error === NEEDS_INVITE) {
      await recordAudit(client, {
        action: 'sign_in_refused',
        principal: known,
        details: { reason: error === REFUSED ? 'account_unavailable' : 'invite_required' },
        ip: request.ip,
      }).catch(() => {
        // Auditing is best effort after rollback: the original refusal must remain the response.
      });
    }
    throw error;
  } finally {
    client.release();
  }
}
