import type { OverviewCounts } from '@invictus/db';
import type { FastifyInstance } from 'fastify';

export type OverviewStore = { readonly counts: (now: Date) => Promise<OverviewCounts> };

/**
 * What waits on a maintainer, in one read: open suspensions, hooks nobody has reviewed, invitations and bans in force,
 * and banners showing. A count the database could not give is an error, never a zero. Read-only.
 */
export function registerOverview(
  app: FastifyInstance,
  deps: { readonly store: OverviewStore; readonly now: () => Date },
): void {
  app.get('/overview', async () => {
    const now = deps.now();
    return { asOf: now.toISOString(), ...(await deps.store.counts(now)) };
  });
}
