import type { DeliveryBacklog } from '@invictus/db';
import type { FastifyInstance } from 'fastify';
import type { DeliveriesSettings } from './settings.ts';

export type DeliveriesStore = {
  readonly backlog: (reasons: number, failedSince: Date) => Promise<DeliveryBacklog[]>;
  readonly telegramLinks: () => Promise<number>;
};

const REASONS = 20;

/**
 * How alert deliveries to a channel stand: pending with the age of the oldest, and failed by reason within the window
 * `console.deliveries` says. A channel with nothing pending and nothing failed in the window is absent, not a row of
 * zeros. The Telegram figure is the number of linked chats, never a chat id or a message. Never whose a delivery is or
 * what it says. Read-only: no change, no step-up.
 */
export function registerDeliveries(
  app: FastifyInstance,
  deps: {
    readonly store: DeliveriesStore;
    readonly now: () => Date;
    readonly settings: () => DeliveriesSettings;
  },
): void {
  app.get('/deliveries', async () => {
    const now = deps.now();
    const { windowHours } = deps.settings();
    const failedSince = new Date(now.getTime() - windowHours * 3_600_000);
    const [rows, linkedChats] = await Promise.all([
      deps.store.backlog(REASONS, failedSince),
      deps.store.telegramLinks(),
    ]);
    return {
      asOf: now.toISOString(),
      windowHours,
      channels: rows.map((row) => ({
        channel: row.channel,
        pending: row.pending,
        oldestPendingAgeSeconds:
          row.oldestPendingAt === null
            ? null
            : Math.max(0, Math.round((now.getTime() - row.oldestPendingAt.getTime()) / 1000)),
        failed: row.failed,
      })),
      telegram: { linkedChats },
    };
  });
}
