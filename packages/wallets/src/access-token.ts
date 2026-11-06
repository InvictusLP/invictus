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
  let readAt = Number.NEGATIVE_INFINITY;

  let attemptedAt = Number.NEGATIVE_INFINITY;

  const read = async (): Promise<void> => {
    attemptedAt = now();
    try {
      keys = await fetchKeys();
      readAt = now();
    } catch {
      throw new AccessTokenError('keys-unavailable');
    }
  };

  const has = (kid: string | undefined) => keys?.keys.some((key) => key.kid === kid) === true;

  return async function verifyAccessToken(token: string): Promise<AccessClaims> {
    let kid: string;
    try {
      const encoded = token.split('.')[0] ?? '';
      if (token.length > MAX_TOKEN || encoded.length > MAX_HEADER) throw new AccessTokenError('invalid');
      kid = header.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))).kid;
    } catch {
      throw new AccessTokenError('invalid');
    }
    // A key the vendor withdrew stops working within `keysMaxAgeMs`; an unknown `kid` reads at most once per minute.
    if (!keys || now() - readAt >= keysMaxAgeMs || (!has(kid) && now() - attemptedAt >= refetchMinMs)) await read();
    if (!keys || !has(kid)) throw new AccessTokenError('invalid');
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
