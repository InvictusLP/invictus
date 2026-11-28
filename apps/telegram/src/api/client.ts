import { type Delivery, deliveryPageSchema, telegramLinkSchema, telegramStatusSchema } from '@invictus/contracts';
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
 * followed, so the credential goes to the configured origin only. A link answer's body is never read, and a status
 * body is read only through the contract's schema; nothing the api says reaches a log or a chat unparsed.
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
    async status(telegramUser) {
      const query = new URLSearchParams({ telegramUser });
      const response = await send(`${origin}/v1/telegram/status?${query}`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: `Bearer ${token}` },
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return 'unlinked';
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        return 'unavailable';
      }
      const parsed = telegramStatusSchema.safeParse(await response.json());
      return parsed.success ? parsed.data : 'unavailable';
    },
  };
}

export type DeliveryApi = {
  /** `GET /v1/telegram/deliveries`: the oldest pending messages, one page. Throws when the api does not answer well. */
  pending: (limit: number) => Promise<Delivery[]>;
  /** `POST /v1/telegram/deliveries/{id}/ack`: true once the api has it (204, and 404 for one already gone). */
  ack: (id: string) => Promise<boolean>;
};

/**
 * The delivery routes of the same internal listener, on the same terms as `apiClient`. A page is parsed against the
 * contract before any of it is used, so a malformed answer is a failed pull and nothing is sent.
 */
export function deliveryClient({ origin, token, timeoutMs, send = fetch }: ApiClientOptions): DeliveryApi {
  const init = (method: string) => ({
    method,
    redirect: 'error' as const,
    signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${token}` },
  });
  return {
    async pending(limit) {
      const response = await send(`${origin}/v1/telegram/deliveries?limit=${limit}`, init('GET'));
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error('deliveries unavailable');
      }
      return deliveryPageSchema.parse(await response.json()).items;
    },
    async ack(id) {
      // The same delivery always has the same key, so a retried acknowledgement is one acknowledgement.
      const response = await send(`${origin}/v1/telegram/deliveries/${encodeURIComponent(id)}/ack`, {
        ...init('POST'),
        headers: { ...init('POST').headers, 'idempotency-key': `ack-${id}` },
      });
      await response.body?.cancel();
      return response.status === 204 || response.status === 404;
    },
  };
}
