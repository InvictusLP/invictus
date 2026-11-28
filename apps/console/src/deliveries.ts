import type { DeliveryBacklog } from '@invictus/db';
import type { FastifyInstance } from 'fastify';

export type DeliveriesStore = { readonly backlog: (reasons: number) => Promise<DeliveryBacklog[]> };

const REASONS = 20;

/**
 * How alert deliveries to a channel stand: pending with the age of the oldest, and failed by reason. A channel with
 * nothing pending and nothing failed is absent, not a row of zeros. Never whose a delivery is or what it says.
 * Read-only: no change, no step-up.
 */
export function registerDeliveries(
  app: FastifyInstance,
  deps: { readonly store: DeliveriesStore; readonly now: () => Date },
): void {
  app.get('/deliveries', async () => {
    const now = deps.now();
    const rows = await deps.store.backlog(REASONS);
    return {
      asOf: now.toISOString(),
      channels: rows.map((row) => ({
        channel: row.channel,
        pending: row.pending,
        oldestPendingAgeSeconds:
          row.oldestPendingAt === null
            ? null
            : Math.max(0, Math.round((now.getTime() - row.oldestPendingAt.getTime()) / 1000)),
        failed: row.failed,
      })),
    };
  });
}
