import { telegramLinkSchema } from '@invictus/contracts';
import type { LinkApi, LinkOutcome } from '../commands/link.ts';

export type ApiClientOptions = {
  /** The api's internal origin, without a path. */
  readonly origin: string;
  /** The service credential the internal listener accepts. */
  readonly token: string;
  readonly timeoutMs: number;
  /** `fetch`, or a stand-in in a test. */
  readonly send?: typeof fetch;
};

/**
 * The api's internal listener as `LinkApi`. The origin is the operator's own configuration on the private network, not
 * a URL anyone else chose, which is why this file is the one place of the app that calls `fetch`. Redirects are not
 * followed, so the credential goes to the configured origin only. The body of an answer is never read: the status is
 * the whole answer, and nothing the api says reaches a log or a chat.
 */
export function apiClient({ origin, token, timeoutMs, send = fetch }: ApiClientOptions): LinkApi {
  return {
    async link(request, idempotencyKey): Promise<LinkOutcome> {
      const body = telegramLinkSchema.parse(request);
      const response = await send(`${origin}/v1/telegram/link`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify(body),
      });
      await response.body?.cancel();
      if (response.status === 204) return 'linked';
      if (response.status === 404) return 'invalid';
      if (response.status === 409) return 'taken';
      return 'unavailable';
    },
  };
}
