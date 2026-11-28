import type { OutboxBacklog, WebhookBacklog } from '@invictus/db';
import type { FastifyInstance } from 'fastify';

export type QueuesStore = {
  readonly outbox: () => Promise<OutboxBacklog[]>;
  readonly webhooks: () => Promise<WebhookBacklog[]>;
};

/**
 * What waits in the database: undispatched outbox rows per topic and unapplied inbound webhooks per provider, each
 * with the age of its oldest. The worker queues live in Redis, which the console cannot read: they are listed as
 * unavailable with that reason, never as zero. Read-only: no change, no step-up.
 */
export function registerQueues(
  app: FastifyInstance,
  deps: { readonly store: QueuesStore; readonly now: () => Date },
): void {
  app.get('/queues', async () => {
    const now = deps.now();
    const age = (at: Date) => Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
    const [outbox, webhooks] = await Promise.all([deps.store.outbox(), deps.store.webhooks()]);
    return {
      asOf: now.toISOString(),
      outbox: outbox.map((row) => ({ topic: row.topic, pending: row.pending, oldestAgeSeconds: age(row.oldestAt) })),
      webhooks: webhooks.map((row) => ({
        provider: row.provider,
        pending: row.pending,
        oldestAgeSeconds: age(row.oldestAt),
      })),
      workerQueues: { state: 'unavailable', reason: 'the console has no access to the queue Redis' },
    };
  });
}
