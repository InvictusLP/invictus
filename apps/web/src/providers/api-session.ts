import { type Account as ApiAccount, accountSchema } from '@invictus/contracts';
import { post, remove } from '@/api';
import { turnstileToken } from '@/lib/turnstile';

/**
 * Exchanges the vendor's access token for INVICTUS's own session (`POST /v1/session`, answered with the account and an
 * HttpOnly cookie the browser keeps). The challenge is answered first, because the API checks it before the token.
 * Fails with the API's refusal: a closed account, a refused token, a failed challenge are never signed in.
 */
export async function openSession(
  getAccessToken: () => Promise<string | null>,
  siteKey: string | null,
): Promise<ApiAccount> {
  if (!siteKey) throw new Error('Sign-in is not set up: the challenge has no site key.');
  const turnstile = await turnstileToken(siteKey);
  const privyToken = await getAccessToken();
  if (!privyToken) throw new Error('The sign-in provider gave no token.');
  return post('/v1/session', { privyToken, turnstileToken: turnstile }, accountSchema, {
    idempotencyKey: `session-${crypto.randomUUID()}`,
  });
}

/** Ends this session on the API (`DELETE /v1/session`), which also clears its cookie. */
export const closeSession = () => remove('/v1/session');
