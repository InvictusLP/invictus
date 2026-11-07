import type { AccessClaims } from '@invictus/wallets';
import type { Env } from '../env.ts';
import type { OpenedSession, OpenRequest } from './open-session.ts';
import { createPrivyVerifier } from './privy.ts';
import { createTurnstile } from './turnstile.ts';

/** What a sign-in checks before it opens a session: the form's challenge and the vendor's token. */
export type SignInChecks = {
  readonly verifyAccessToken: (token: string) => Promise<AccessClaims>;
  /** False for a failed challenge; throws when the challenge service cannot be asked. */
  readonly verifyTurnstile: (token: string, ip: string) => Promise<boolean>;
};

/** The checks and the one transaction that opens a session. */
export type SignIn = {
  readonly checks: SignInChecks;
  readonly open: (request: OpenRequest, beforeRevoke?: () => Promise<void>) => Promise<OpenedSession>;
};

/** The checks the environment configures, or none: without every key, sign-in is refused (fail closed). */
export function signInChecks(
  env: Pick<Env, 'PRIVY_APP_ID' | 'PRIVY_JWKS_URL' | 'TURNSTILE_SECRET'>,
): SignInChecks | undefined {
  const { PRIVY_APP_ID: appId, PRIVY_JWKS_URL: jwksUrl, TURNSTILE_SECRET: secret } = env;
  if (!appId || !jwksUrl || !secret) return undefined;
  return { verifyAccessToken: createPrivyVerifier({ appId, jwksUrl }), verifyTurnstile: createTurnstile(secret) };
}
