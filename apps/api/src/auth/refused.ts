import type { PrivateClient } from './db.ts';

/**
 * Whether the account may no longer hold a session, by the rules sign-in applies: not active, under a suspension no one
 * has lifted, or tied to a sanctioned address. One read of the caller's own rows; the sanctions list is keyed by its
 * primary key.
 */
const REFUSED = `
SELECT (
  EXISTS (SELECT 1 FROM users.principals WHERE id = $1 AND status <> 'active')
  OR EXISTS (SELECT 1 FROM compliance.suspensions WHERE principal_id = $1 AND decision IS DISTINCT FROM 'lifted')
  OR EXISTS (
    SELECT 1 FROM wallet.wallets w JOIN compliance.sanctioned_addresses s ON s.vm = w.vm AND s.address = w.address
    WHERE w.principal_id = $1 AND w.removed_at IS NULL)
) AS refused`;

const END_ALL = `
UPDATE users.sessions SET revoked_at = now() WHERE principal_id = $1 AND revoked_at IS NULL
RETURNING encode(token_hash, 'hex') AS hash`;

/**
 * Ends every session of a refused account, or answers false for one that is not. The hashes are returned for the caller
 * to tombstone before it commits, as an ended session always is.
 */
export async function endRefusedSessions(client: PrivateClient, principal: string): Promise<string[] | undefined> {
  const { rows } = await client.query<{ refused: boolean }>(REFUSED, [principal]);
  if (!rows[0]?.refused) return undefined;
  const ended = await client.query<{ hash: string }>(END_ALL, [principal]);
  return ended.rows.map((row) => row.hash);
}
