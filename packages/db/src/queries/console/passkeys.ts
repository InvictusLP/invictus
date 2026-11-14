import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import type { ConsoleRole } from './sessions.ts';

export type PasskeyOwner = Readonly<{
  passkeyId: string;
  maintainerId: string;
  name: string;
  login: string;
  role: ConsoleRole;
  publicKey: Buffer;
  signCount: bigint;
}>;

/** A listed, not removed maintainer by login, with how many passkeys it holds; null when none is listed. */
export const readMaintainer = async (
  db: Kysely<DB>,
  login: string,
): Promise<Readonly<{ id: string; name: string; passkeys: number }> | null> => {
  const { rows } = await sql<{ id: string; name: string; passkeys: string }>`
    SELECT m.id, m.name, (SELECT count(*) FROM console.passkeys p WHERE p.maintainer_id = m.id AND p.removed_at IS NULL)
      AS passkeys
    FROM console.maintainers m WHERE m.login = ${login} AND m.removed_at IS NULL`.execute(db);
  const row = rows[0];
  return row ? { id: row.id, name: row.name, passkeys: Number(row.passkeys) } : null;
};

/** The passkey with this credential id and its active maintainer; null when it is unknown, removed or its owner is. */
export const findPasskey = async (db: Kysely<DB>, credentialId: Buffer): Promise<PasskeyOwner | null> => {
  const { rows } = await sql<{
    id: string;
    maintainer_id: string;
    name: string;
    login: string;
    role: ConsoleRole;
    public_key: Buffer;
    sign_count: string;
  }>`
    SELECT p.id, p.maintainer_id, m.name, m.login, m.role, p.public_key, p.sign_count
    FROM console.passkeys p JOIN console.maintainers m ON m.id = p.maintainer_id
    WHERE p.credential_id = ${credentialId} AND p.removed_at IS NULL AND m.removed_at IS NULL`.execute(db);
  const row = rows[0];
  return row
    ? {
        passkeyId: row.id,
        maintainerId: row.maintainer_id,
        name: row.name,
        login: row.login,
        role: row.role,
        publicKey: row.public_key,
        signCount: BigInt(row.sign_count),
      }
    : null;
};

/** Stores a passkey; false when the credential id is already stored. */
export const addPasskey = async (
  db: Kysely<DB>,
  passkey: Readonly<{ maintainerId: string; credentialId: Buffer; publicKey: Buffer; signCount: bigint }>,
): Promise<boolean> => {
  const { numAffectedRows } = await sql`
    INSERT INTO console.passkeys (maintainer_id, credential_id, public_key, sign_count)
    VALUES (${passkey.maintainerId}, ${passkey.credentialId}, ${passkey.publicKey}, ${passkey.signCount})
    ON CONFLICT (credential_id) DO NOTHING`.execute(db);
  return numAffectedRows === 1n;
};

/**
 * Moves a passkey's counter forward. An authenticator's counter must rise with every use, so an equal or lower one is
 * a replay or a clone and is refused; an authenticator that never counts (0 and 0) is allowed.
 */
export const advanceSignCount = async (db: Kysely<DB>, passkeyId: string, count: bigint): Promise<boolean> => {
  const { numAffectedRows } = await sql`
    UPDATE console.passkeys SET sign_count = ${count}
    WHERE id = ${passkeyId} AND removed_at IS NULL AND (${count} > sign_count OR (${count} = 0 AND sign_count = 0))`.execute(
    db,
  );
  return numAffectedRows === 1n;
};

/** Opens a session and records the sign-in in the audit log, in one transaction. */
export const openConsoleSession = async (
  db: Kysely<DB>,
  session: Readonly<{
    maintainerId: string;
    tokenHash: Buffer;
    deviceHash: Buffer;
    now: Date;
    ip: string;
    method: string;
  }>,
): Promise<string> =>
  db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string }>`
      INSERT INTO console.sessions (maintainer_id, token_hash, device_hash, started_at, last_active_at)
      VALUES (${session.maintainerId}, ${session.tokenHash}, ${session.deviceHash}, ${session.now}, ${session.now})
      RETURNING id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new Error('the session was not stored');
    await recordMaintainerAudit(trx, {
      maintainerId: session.maintainerId,
      action: 'sign_in',
      subject: id,
      details: { method: session.method },
      ip: session.ip,
    });
    return id;
  });

/** One record of a maintainer's act in the append-only audit log (`audit.append`, the only way in). */
export const recordMaintainerAudit = async (
  db: Kysely<DB>,
  entry: Readonly<{
    maintainerId: string | null;
    action: string;
    subject?: string;
    details?: Readonly<Record<string, string | number>>;
    ip: string;
  }>,
): Promise<void> => {
  await sql`SELECT audit.append('maintainer', ${entry.maintainerId}, ${entry.action}, ${entry.subject ?? null},
    ${JSON.stringify(entry.details ?? {})}::jsonb, ${entry.ip}::inet)`.execute(db);
};

/** The credential ids of a maintainer's active passkeys. */
export const listPasskeyIds = async (db: Kysely<DB>, maintainerId: string): Promise<Buffer[]> => {
  const { rows } = await sql<{ credential_id: Buffer }>`
    SELECT credential_id FROM console.passkeys WHERE maintainer_id = ${maintainerId} AND removed_at IS NULL`.execute(
    db,
  );
  return rows.map((row) => row.credential_id);
};
