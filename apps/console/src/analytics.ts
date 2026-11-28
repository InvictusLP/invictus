import type { Signups } from '@invictus/db';
import type { FastifyInstance } from 'fastify';
import type { AnalyticsSettings } from './settings.ts';

export type AnalyticsStore = { readonly signups: (now: Date, days: number) => Promise<Signups> };

/**
 * Accounts by status and sign-ups per UTC day, counted from the database as it stands; no identity is read. Other
 * figures (sessions, operations, fees) wait for their own grants and are not shown, never shown as zero. Read-only.
 */
export function registerAnalytics(
  app: FastifyInstance,
  deps: { readonly store: AnalyticsStore; readonly now: () => Date; readonly settings: () => AnalyticsSettings },
): void {
  app.get('/analytics/signups', async () => {
    const now = deps.now();
    const { windowDays } = deps.settings();
    const { byStatus, perDay } = await deps.store.signups(now, windowDays);
    return { asOf: now.toISOString(), windowDays, byStatus, perDay };
  });
}
