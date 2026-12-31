import { type Account as ApiAccount, accountSchema } from '@invictus/schemas';
import { post, remove } from '@/api';
import { POSITIONS_BINDING_RESPONSE, positionsBindingEnabled, validPositionsBinding } from '@/api/positions-binding';
import { turnstileToken } from '@/lib/turnstile';

/**
 * Exchanges the vendor's access token for INVICTUS's own session (`POST /v1/session`, answered with the account and an
 * HttpOnly cookie the browser keeps). The challenge is answered first, because the API checks it before the token.
 * Fails with the API's refusal: a closed account, a refused token, a failed challenge are never signed in.
 */
export async function openSession(
  getAccessToken: () => Promise<string | null>,
  siteKey: string | null,
  signal?: AbortSignal,
): Promise<ApiAccount & { positionsBinding?: string }> {
  const bound = positionsBindingEnabled();
  signal?.throwIfAborted();
  if (!siteKey) throw new Error('Sign-in is not set up: the challenge has no site key.');
  const turnstile = await turnstileToken(siteKey);
  signal?.throwIfAborted();
  const privyToken = await getAccessToken();
  signal?.throwIfAborted();
  if (!privyToken) throw new Error('The sign-in provider gave no token.');
  let binding: string | null = null;
  const account = await post('/v1/session', { privyToken, turnstileToken: turnstile }, accountSchema, {
    idempotencyKey: `session-${crypto.randomUUID()}`,
    ...(signal ? { signal } : {}),
    ...(bound
      ? {
          boundSession: true,
          afterAccepted: (headers: Headers) => {
            binding = headers.get(POSITIONS_BINDING_RESPONSE);
          },
        }
      : {}),
  });
  if (!bound) return account;
  if (!validPositionsBinding(binding)) throw new Error('The API did not confirm the Positions account.');
  return { ...account, positionsBinding: binding };
}

/** Ends this session on the API (`DELETE /v1/session`), which also clears its cookie. */
export const closeSession = () => remove('/v1/session', positionsBindingEnabled());
