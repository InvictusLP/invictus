// The errors a request can end in, so a screen can show what failed and whether a retry helps.

type ApiErrorKind =
  /** The request did not reach the API, or no answer came back. */
  | 'network'
  /** The API limited this client. */
  | 'rate-limited'
  /** The API answered with an error of its own. */
  | 'server'
  /** The API refused the request as it was sent: asking again the same way cannot help. */
  | 'rejected'
  /** The answer did not have the agreed shape, so nothing of it is shown. */
  | 'invalid-answer';

const MESSAGES: Record<ApiErrorKind, string> = {
  network: 'The API could not be reached.',
  'rate-limited': 'Too many requests were sent in a short time.',
  server: 'The API failed while preparing the answer.',
  rejected: 'The API refused the request.',
  'invalid-answer': 'The API sent an answer in a shape this version of the app does not understand.',
};

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  /** How long the API asked the client to wait, when it said so. */
  readonly retryAfterSeconds: number | undefined;
  /** The HTTP status of the answer, or null when no answer came back. */
  readonly status: number | null;
  /**
   * Why the API refused a request, in its own words, for a refusal the user can act on (a range too wide, a pool that
   * takes no deposit). Only a `rejected` error carries it; every other kind says only what its kind means.
   */
  readonly reason: string | undefined;

  constructor(
    kind: ApiErrorKind,
    options: { status?: number; retryAfterSeconds?: number | undefined; reason?: string | undefined } = {},
  ) {
    super(MESSAGES[kind]);
    this.name = 'ApiError';
    this.kind = kind;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.status = options.status ?? null;
    this.reason = kind === 'rejected' ? options.reason : undefined;
  }

  /** True when sending the same request again can succeed. A route the API does not serve yet (501) cannot. */
  get retryable() {
    return this.kind !== 'rejected' && this.kind !== 'invalid-answer' && this.status !== 501;
  }
}
