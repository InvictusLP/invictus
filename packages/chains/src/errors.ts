/**
 * What went wrong with a call. `provider`, `invalid` and `open` move on to the next endpoint; `rate` and `fatal`
 * shed or disable the endpoint; `capability` means it lacks the method; `request` is the caller's (a revert, a range
 * too large) and fails the same everywhere; `unavailable` and `saturated` end a call.
 */
export type ErrorKind =
  | 'provider'
  | 'rate'
  | 'fatal'
  | 'capability'
  | 'request'
  | 'invalid'
  | 'open'
  | 'unavailable'
  | 'saturated';

/** A chain read that failed. It names the endpoint by id and never carries a URL, a key or a provider's text. */
export class ChainError extends Error {
  readonly kind: ErrorKind;
  readonly endpoint: string | undefined;
  /** For `rate`: how long the endpoint asked to be left alone. */
  readonly retryAfterMs: number | undefined;

  constructor(kind: ErrorKind, message: string, details: { endpoint?: string; retryAfterMs?: number } = {}) {
    super(message);
    this.name = 'ChainError';
    this.kind = kind;
    this.endpoint = details.endpoint;
    this.retryAfterMs = details.retryAfterMs;
  }
}
