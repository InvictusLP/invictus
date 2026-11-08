import { createHash, randomBytes } from 'node:crypto';
import { AccessTokenError } from '@invictus/wallets';
import { deviceOf } from '../../auth/device.ts';
import { cacheSession, revokeCached } from '../../auth/sessions.ts';
import { TurnstileUnavailable } from '../../auth/turnstile.ts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { readAccount } from './me.ts';

const UNAVAILABLE = () =>
  new AppError(503, 'sign_in_unavailable', 'Sign-in is not available', { retryAfterSeconds: 30 });

/**
 * Exchanges a verified vendor token for a session. Fails closed at every step: no configured keys, a challenge that
 * cannot be checked, or a key set that cannot be read each end in 503 and no session. The cookie value is 32 random
 * bytes; only its SHA-256 is stored. A session this request already carried ends first, so one id never outlives a
 * sign-in (no fixation).
 */
export const createSession = handler('createSession', async (ctx, { body }, call): Promise<Output<'createSession'>> => {
  const { signIn, settings, clock } = ctx;
  if (!signIn) throw UNAVAILABLE();
  try {
    if (!(await signIn.checks.verifyTurnstile(body.turnstileToken, call.ip))) {
      throw new AppError(403, 'challenge_failed', 'The challenge was not passed');
    }
  } catch (error) {
    if (error instanceof TurnstileUnavailable) throw UNAVAILABLE();
    throw error;
  }
  const claims = await signIn.checks.verifyAccessToken(body.privyToken).catch((error: unknown) => {
    if (error instanceof AccessTokenError) {
      throw error.reason === 'keys-unavailable'
        ? UNAVAILABLE()
        : new AppError(401, 'invalid_token', 'The sign-in token was refused');
    }
    throw error;
  });
  const cookie = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(cookie).digest();
  const { sessionAbsoluteMs } = settings()['api.gate'];
  const previousSession = call.session;
  const { principal } = await signIn.open(
    {
      privyUserId: claims.userId,
      tokenHash: hash,
      device: deviceOf(call.userAgent),
      previousHash: call.session ? Buffer.from(call.session, 'hex') : undefined,
      inviteCode: body.inviteCode,
      open: settings()['api.account'].open,
      ip: call.ip,
    },
    // After admission, tombstone before the database ends the carried session. A Redis failure rolls back; a commit
    // failure after the tombstone leaves the session refused while its row is live.
    previousSession ? () => revokeCached(ctx.services.redis, ctx.env, [previousSession], sessionAbsoluteMs) : undefined,
  );
  await cacheSession(ctx.services.redis, ctx.env, {
    hash: hash.toString('hex'),
    principal,
    nowMs: clock.now(),
    absoluteMs: sessionAbsoluteMs,
  });
  call.cookie.set(cookie, Math.floor(sessionAbsoluteMs / 1000));
  return call.db(principal, (client) =>
    readAccount(client, settings()['api.account'].consents, Math.floor(clock.now() / 1000)),
  );
});
