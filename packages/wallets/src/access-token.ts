import { createLocalJWKSet, errors, type JSONWebKeySet, jwtVerify } from 'jose';
import { z } from 'zod';

export type AccessTokenOptions = {
  /** The issuer the token must name. */
  readonly issuer: string;
  /** The audience (the app id) the token must name. */
  readonly audience: string;
  /** Reads the vendor's key set; the caller decides how it is fetched (guarded). */
  readonly fetchKeys: () => Promise<JSONWebKeySet>;
  /** The clock in milliseconds; replaced in tests only. */
  readonly now?: () => number;
  /** The least time between two key-set reads; an unknown `kid` cannot make more. */
  readonly refetchMinMs?: number;
  /** The longest a key set is trusted without being read again, a withdrawn key included. */
  readonly keysMaxAgeMs?: number;
  /** Seconds a token may be off the clock. */
  readonly clockToleranceS?: number;
};

export type AccessTokenReason = 'invalid' | 'expired' | 'keys-unavailable';

export class AccessTokenError extends Error {
  readonly reason: AccessTokenReason;
  constructor(reason: AccessTokenReason) {
    super(`access token refused (${reason})`);
    this.name = 'AccessTokenError';
    this.reason = reason;
  }
}

/** What a verified token states about its user: the vendor's user id. */
export type AccessClaims = { readonly userId: string; readonly expiresAt: number };

const REFETCH_MIN_MS = 60_000;
const KEYS_MAX_AGE_MS = 600_000;
const MAX_TOKEN = 4096;
const MAX_HEADER = 512;
const header = z.object({ alg: z.literal('ES256'), kid: z.string().min(1).max(128) });
const MAX_KEYS = 32;
/** The vendor's key set, bounded; each key is checked by the verifier when it is used. */
const keySet = z.object({
  keys: z.array(z.looseObject({ kty: z.string().max(16), kid: z.string().min(1).max(128).optional() })).max(MAX_KEYS),
});
const subject = z.string().min(1).max(256);
const expiry = z.number().int().positive();
const ALGORITHM = 'ES256';

/**
 * Verifies a vendor access token: ES256 only (`none` and the shared-secret algorithms are refused), the key picked by
 * `kid` from the vendor's set, and `iss`, `aud`, `exp` and `nbf` checked. The key set is cached; an unknown `kid`
 * reads it again at most once per `refetchMinMs`, so a flood of made-up ids costs one read a minute. Every refusal is
 * an `AccessTokenError`, never the library's own.
 */
export function createAccessTokenVerifier(options: AccessTokenOptions) {
  const {
    issuer,
    audience,
    fetchKeys,
    now = Date.now,
    refetchMinMs = REFETCH_MIN_MS,
    keysMaxAgeMs = KEYS_MAX_AGE_MS,
  } = options;
  let keys: JSONWebKeySet | undefined;
  /** When the trusted key set was read; only a successful read moves it. */
  let readAt = Number.NEGATIVE_INFINITY;
  /** When a read was last tried, failed or not; it throttles reads and never makes a key set fresher. */
  let triedAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | undefined;

  const load = async (): Promise<void> => {
    triedAt = now();
    try {
      // Parsed before it is trusted: a malformed answer is `keys-unavailable` and never makes the key set fresh.
      keys = keySet.parse(await fetchKeys()) as JSONWebKeySet;
      readAt = triedAt;
    } catch {
      throw new AccessTokenError('keys-unavailable');
    }
  };

  // One read at a time: callers that arrive while it runs wait for it, so an older answer never lands after a newer one.
  // `finally` runs after `pending` is set, also when `fetchKeys` throws before it returns a promise.
  const read = (): Promise<void> => {
    pending ??= load().finally(() => {
      pending = undefined;
    });
    return pending;
  };

  const has = (kid: string | undefined) => keys?.keys.some((key) => key.kid === kid) === true;
  const fresh = () => keys !== undefined && now() - readAt < keysMaxAgeMs;

  return async function verifyAccessToken(token: string): Promise<AccessClaims> {
    let kid: string;
    try {
      const encoded = token.split('.')[0] ?? '';
      if (token.length > MAX_TOKEN || encoded.length > MAX_HEADER) throw new AccessTokenError('invalid');
      kid = header.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))).kid;
    } catch {
      throw new AccessTokenError('invalid');
    }
    // A key the vendor withdrew stops working within `keysMaxAgeMs`, also when the vendor cannot be reached; reads,
    // an unknown `kid` included, are at most one per `refetchMinMs`.
    if ((!fresh() || !has(kid)) && (pending || now() - triedAt >= refetchMinMs)) await read();
    if (!keys || !fresh()) throw new AccessTokenError('keys-unavailable');
    if (!has(kid)) throw new AccessTokenError('invalid');
    try {
      const { payload } = await jwtVerify(token, createLocalJWKSet(keys), {
        algorithms: [ALGORITHM],
        issuer,
        audience,
        clockTolerance: options.clockToleranceS ?? 5,
        currentDate: new Date(now()),
        requiredClaims: ['sub', 'exp'],
      });
      return { userId: subject.parse(payload.sub), expiresAt: expiry.parse(payload.exp) };
    } catch (error) {
      throw new AccessTokenError(error instanceof errors.JWTExpired ? 'expired' : 'invalid');
    }
  };
}

export type AccessTokenVerifier = ReturnType<typeof createAccessTokenVerifier>;
