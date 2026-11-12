import type pg from 'pg';

/** What the api records. A new action is added here, with the details it may carry. */
const AUDIT_ACTIONS = [
  'sign_in',
  'sign_in_refused',
  'session_revoke',
  'wallet_remove',
  'identity_link',
  'identity_unlink',
  'consent_accept',
] as const;
type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** A detail is a short code or a count: no free text, so no secret or personal text can be put in a record. */
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

export type AuditEntry = {
  readonly action: AuditAction;
  /** The principal who acted; absent when no account is known (a refused sign-in of an unknown account). */
  readonly principal: string | undefined;
  /** What it was done to: an id, never a name or an address's secret part. */
  readonly subject?: string;
  readonly details?: Readonly<Record<string, string | number>>;
  readonly ip: string;
};

const check = ({ subject, details }: AuditEntry): void => {
  if (subject !== undefined && !CODE.test(subject)) throw new TypeError('An audit subject must be a short code');
  for (const [name, value] of Object.entries(details ?? {})) {
    if (!CODE.test(name) || (typeof value === 'string' ? !CODE.test(value) : !Number.isSafeInteger(value)))
      throw new TypeError(`An audit detail must be a short code or an integer: ${name}`);
  }
};

/**
 * Appends one record to the hash-chained log (`audit.append`, the only way to write it). Pass the client of the
 * transaction the action runs in, so the record commits or rolls back with it.
 */
export async function recordAudit(client: pg.Pool | pg.PoolClient, entry: AuditEntry): Promise<void> {
  check(entry);
  await client.query('SELECT audit.append($1, $2, $3, $4, $5, $6)', [
    'principal',
    entry.principal ?? null,
    entry.action,
    entry.subject ?? null,
    JSON.stringify(entry.details ?? {}),
    entry.ip,
  ]);
}
