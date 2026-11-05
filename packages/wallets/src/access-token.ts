import { createLocalJWKSet, errors, type JSONWebKeySet, jwtVerify } from 'jose';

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
const ALGORITHM = 'ES256';

/**
 * Verifies a vendor access token: ES256 only (`none` and the shared-secret algorithms are refused), the key picked by
 * `kid` from the vendor's set, and `iss`, `aud`, `exp` and `nbf` checked. The key set is cached; an unknown `kid`
 * reads it again at most once per `refetchMinMs`, so a flood of made-up ids costs one read a minute. Every refusal is
 * an `AccessTokenError`, never the library's own.
 */
export function createAccessTokenVerifier(options: AccessTokenOptions) {
  const { issuer, audience, fetchKeys, now = Date.now, refetchMinMs = REFETCH_MIN_MS } = options;
  let keys: JSONWebKeySet | undefined;
  let readAt = Number.NEGATIVE_INFINITY;

  const read = async (): Promise<void> => {
    readAt = now();
    try {
      keys = await fetchKeys();
    } catch {
      throw new AccessTokenError('keys-unavailable');
    }
  };

  const has = (kid: string | undefined) => keys?.keys.some((key) => key.kid === kid) === true;

  return async function verifyAccessToken(token: string): Promise<AccessClaims> {
    let kid: string | undefined;
    try {
      const header = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
        kid?: unknown;
        alg?: unknown;
      };
      if (header.alg !== ALGORITHM || typeof header.kid !== 'string') throw new AccessTokenError('invalid');
      kid = header.kid;
    } catch {
      throw new AccessTokenError('invalid');
    }
    if (!keys || (!has(kid) && now() - readAt >= refetchMinMs)) await read();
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
      return { userId: payload.sub as string, expiresAt: payload.exp as number };
    } catch (error) {
      throw new AccessTokenError(error instanceof errors.JWTExpired ? 'expired' : 'invalid');
    }
  };
}

export type AccessTokenVerifier = ReturnType<typeof createAccessTokenVerifier>;
