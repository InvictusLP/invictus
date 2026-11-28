import { createHash } from 'node:crypto';
import type { Db, PrivateClient } from '../auth/db.ts';
import type { Idempotency } from './idempotency.ts';
import { AppError } from './problem.ts';

/** What claiming a key found: this call may run, or it is a repeat to answer with the first answer, or it is refused. */
export type Claim = Readonly<{ kind: 'run' }> | Readonly<{ kind: 'replay'; status: number; body: unknown }>;

type Stored = { route: string; request_hash: Buffer; response_status: number; response: unknown };

const CLAIM = `
INSERT INTO system.idempotency_keys (principal_id, key, route, request_hash, resource, response_status, expires_at)
VALUES ($1, $2, $3, $4, '', 0, now() + $5 * interval '1 second')
ON CONFLICT (principal_id, key) DO UPDATE
  SET route = excluded.route, request_hash = excluded.request_hash, response_status = 0, response = NULL,
      expires_at = excluded.expires_at
  WHERE system.idempotency_keys.expires_at < now()
RETURNING 1`;
const READ = `SELECT route, request_hash, response_status, response FROM system.idempotency_keys WHERE key = $1`;
const FINISH = `
UPDATE system.idempotency_keys SET response_status = $2, response = $3, expires_at = now() + $4 * interval '1 second'
WHERE key = $1`;
// A write that failed leaves nothing a repeat must wait for: the key is let go at once.
const RELEASE = `UPDATE system.idempotency_keys SET expires_at = now() - interval '1 second' WHERE key = $1`;

const hashOf = (route: string, requestHash: string): Buffer =>
  createHash('sha256').update(`${route}\n${requestHash}`).digest();

/**
 * Claims a write's key for the account before its handler runs. A key never seen, or one that expired, is claimed and the
 * write runs. A live key with the same route and body is a repeat: answered with the first answer once it has one, and
 * 409 `idempotency_in_progress` while the first is still running. A live key with another route or body is 422
 * `idempotency_key_reused`: the second write is never run. Row-level security scopes every statement to the account.
 */
export async function claimKey(
  db: Db,
  principal: string,
  key: Idempotency,
  route: string,
  inFlightSeconds: number,
): Promise<Claim> {
  const request = hashOf(route, key.requestHash);
  return db(principal, async (client: PrivateClient) => {
    if ((await client.query(CLAIM, [principal, key.key, route, request, inFlightSeconds])).rowCount === 1)
      return { kind: 'run' } as const;
    const stored = (await client.query<Stored>(READ, [key.key])).rows[0];
    // Gone between the two statements (purged): the caller asks again and claims it.
    if (!stored) throw new AppError(409, 'idempotency_in_progress', 'Try the write again', { retryAfterSeconds: 1 });
    if (stored.route !== route || !stored.request_hash.equals(request))
      throw new AppError(422, 'idempotency_key_reused', 'This Idempotency-Key was used for another request');
    if (stored.response_status === 0)
      throw new AppError(409, 'idempotency_in_progress', 'The first write with this key is still running', {
        retryAfterSeconds: 1,
      });
    return { kind: 'replay', status: stored.response_status, body: stored.response } as const;
  });
}

/** Keeps the answer of a claimed write for `retainSeconds`; a repeat is answered with it. */
export async function finishKey(
  db: Db,
  principal: string,
  key: Idempotency,
  status: number,
  body: unknown,
  retainSeconds: number,
): Promise<void> {
  await db(principal, async (client) => {
    await client.query(FINISH, [key.key, status, body === undefined ? null : JSON.stringify(body), retainSeconds]);
  });
}

/** Lets a failed write's key go, so the client may send the write again. */
export async function releaseKey(db: Db, principal: string, key: Idempotency): Promise<void> {
  await db(principal, async (client) => {
    await client.query(RELEASE, [key.key]);
  });
}
