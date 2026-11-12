import { pseudonym } from './pseudonym.ts';

/** The security events that are logged. A new one is added here, with the fields it may carry. */
export const SECURITY_EVENTS = [
  'sign_in',
  'step_up',
  'export_intent',
  'confirm_refused',
  'csp_violation',
  'console_access',
] as const;
export type SecurityEvent = (typeof SECURITY_EVENTS)[number];

/**
 * What a security event may say. Every field is an enum, a number or an id that names no secret: there is no free text
 * and no place for a token, a signature, a key or an address's private part, so a caller cannot log one by accident.
 */
export type SecurityFields = Readonly<{
  outcome: 'allowed' | 'refused' | 'failed';
  /** A short code of the reason: `stale_review`, `step_up_missing`, `bad_signature`; letters, digits and `_` only. */
  reason?: string;
  /** The contract's operation id. */
  operationId?: string;
  /** The principal, as the keyed pseudonym of the log line, never the raw id. */
  user?: string;
  /** The method of a step-up or sign-in: `passkey`, `totp`, `wallet`, `email`. */
  method?: string;
  /** For `csp_violation`: the directive and the origin (no path or query) it concerned. */
  directive?: string;
  blockedOrigin?: string;
  documentPath?: string;
}>;

type Sink = { warn: (fields: Record<string, unknown>, message: string) => void };

const CODE = /^[A-Za-z0-9_-]{1,64}$/;
// An origin (`https://host:port`), a scheme alone (`data:`), or the keyword a browser reports instead (`inline`, `eval`).
const ORIGIN = /^(?:[a-z][a-z0-9+.-]*:(?:\/\/[A-Za-z0-9.\-[\]:]{1,253})?|[a-z-]{1,32})$/;

const keep = (value: string | undefined, pattern: RegExp): string | undefined =>
  value !== undefined && pattern.test(value) ? value : undefined;

/** The pseudonym of a principal for the `user` field, under the deployment's rotating key. */
export const userOf = (principal: string, key: string): string => pseudonym(principal, key);

/**
 * Logs one security event at warn level under its own message, `security.<event>`, so a search finds them all. A field
 * whose text is not of the shape its name allows is dropped, not trimmed: what cannot be proven harmless is not written.
 */
export function logSecurityEvent(log: Sink, event: SecurityEvent, fields: SecurityFields): void {
  const clean = {
    event,
    outcome: fields.outcome,
    reason: keep(fields.reason, CODE),
    operationId: keep(fields.operationId, CODE),
    user: keep(fields.user, /^[0-9a-f]{64}$/),
    method: keep(fields.method, CODE),
    directive: keep(fields.directive, CODE),
    blockedOrigin: keep(fields.blockedOrigin, ORIGIN),
    documentPath: keep(fields.documentPath, /^\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]{0,199}$/),
  };
  log.warn(Object.fromEntries(Object.entries(clean).filter(([, value]) => value !== undefined)), `security.${event}`);
}
