import type { DeliveryApi } from '../api/client.ts';
import type { Sender } from './telegram.ts';

export type PassResult = { readonly sent: number; readonly dropped: number; readonly waitMs: number | null };

/**
 * One pass over the pending deliveries, oldest first: send each, then acknowledge it. The api lists a message until it
 * is acknowledged, so `sentIds` (bounded by the caller) remembers what this process sent and only acknowledges it
 * again; that is how a failed acknowledgement does not send twice in this process. Delivery is at least once across a
 * crash between the send and its acknowledgement: Telegram offers no key to make a send idempotent. A `retry` ends the
 * pass, since the next messages would meet the same limit; the caller waits `waitMs`.
 */
export async function deliverPass(deps: {
  readonly api: DeliveryApi;
  readonly send: Sender;
  readonly sentIds: Set<string>;
  readonly pageSize: number;
  readonly sentMemory: number;
}): Promise<PassResult> {
  const { api, send, sentIds, pageSize, sentMemory } = deps;
  let sent = 0;
  let dropped = 0;
  for (const delivery of await api.pending(pageSize)) {
    if (!sentIds.has(delivery.id)) {
      const outcome = await send(delivery.telegramUser, delivery.text);
      if (outcome.kind === 'retry') return { sent, dropped, waitMs: outcome.afterMs };
      if (outcome.kind === 'sent') {
        sentIds.add(delivery.id);
        sent += 1;
      } else dropped += 1;
    }
    if (await api.ack(delivery.id)) sentIds.delete(delivery.id);
  }
  // Keep the memory bounded: the oldest ids go first (a Set iterates in insertion order).
  for (const id of sentIds) {
    if (sentIds.size <= sentMemory) break;
    sentIds.delete(id);
  }
  return { sent, dropped, waitMs: null };
}
