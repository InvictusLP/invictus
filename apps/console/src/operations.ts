import type { StuckOperation } from '@invictus/db';
import type { FastifyInstance } from 'fastify';
import type { OperationsSettings } from './settings.ts';

export type OperationsStore = {
  readonly stuck: (before: Date, limit: number) => Promise<StuckOperation[]>;
};

/**
 * The operations that stand still: submitted or pending for longer than `console.operations` says, oldest first, by
 * kind, chain and age. The account and the request stay out of the console's reach; support views come apart.
 * `truncated` says the list was cut at the limit. Read-only: no change, no step-up.
 */
export function registerOperations(
  app: FastifyInstance,
  deps: { readonly store: OperationsStore; readonly now: () => Date; readonly settings: () => OperationsSettings },
): void {
  app.get('/operations/stuck', async () => {
    const now = deps.now();
    const { stuckAfterMinutes, limit } = deps.settings();
    const rows = await deps.store.stuck(new Date(now.getTime() - stuckAfterMinutes * 60_000), limit + 1);
    return {
      asOf: now.toISOString(),
      stuckAfterMinutes,
      truncated: rows.length > limit,
      items: rows.slice(0, limit).map((row) => ({
        id: row.publicId,
        kind: row.kind,
        chainNo: row.chainNo,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        stuckForSeconds: Math.max(0, Math.round((now.getTime() - row.updatedAt.getTime()) / 1000)),
      })),
    };
  });
}
