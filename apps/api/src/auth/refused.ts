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
RETURNING encode(token_hash, 'hex') AS hash
`;

/**
 * Ends every session of a refused account. Includes previously ended sessions so a later touch can retry cache
 * revocation after a committed update, for one lifetime after revocation regardless of session age.
 * The caller tombstones the hashes after committing.
 */
export async function endRefusedSessions(
  client: PrivateClient,
  principal: string,
  lifetimeMs: number,
): Promise<string[] | undefined> {
  const { rows } = await client.query<{ refused: boolean }>(REFUSED, [principal]);
  const updated = rows[0]?.refused ? (await client.query<{ hash: string }>(END_ALL, [principal])).rows : [];
  const ended = await client.query<{ hash: string }>(
    "SELECT encode(token_hash, 'hex') AS hash FROM users.sessions WHERE principal_id = $1 AND revoked_at IS NOT NULL AND revoked_at > now() - $2 * interval '1 millisecond'",
    [principal, lifetimeMs],
  );
  const hashes = [...new Set([...updated, ...ended.rows].map((row) => row.hash))];
  return hashes.length > 0 ? hashes : undefined;
}
