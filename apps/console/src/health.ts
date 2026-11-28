import type { ChainHealth, RpcHealth } from '@invictus/db';
import type { FastifyInstance } from 'fastify';
import type { HealthSettings } from './settings.ts';

export type HealthStore = {
  readonly chains: () => Promise<ChainHealth[]>;
  readonly rpc: (now: Date, windowHours: number) => Promise<RpcHealth[]>;
};

/** A figure with its state and age: exact when fresh, stale past the limit, and unavailable with the reason, never 0. */
type Figure<T> = { state: 'exact' | 'stale'; value: T; ageSeconds: number } | { state: 'unavailable'; reason: string };

const UNAVAILABLE = (reason: string): Figure<never> => ({ state: 'unavailable', reason });

/** The figure at `at`, read at `now`: stale once older than `staleAfter` seconds. */
const read = <T>(value: T, at: Date, now: Date, staleAfter: number): Figure<T> => {
  const ageSeconds = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  return { state: ageSeconds > staleAfter ? 'stale' : 'exact', value, ageSeconds };
};

/** `errors / requests` as decimal text with four places, or unavailable when nothing was called (no rate of zero calls). */
const errorRate = (requests: bigint, errors: bigint): Figure<string> => {
  if (requests === 0n) return UNAVAILABLE('no calls in the window');
  const tenThousandths = (errors * 10_000n) / requests;
  return {
    state: 'exact',
    value: `${tenThousandths / 10_000n}.${(tenThousandths % 10_000n).toString().padStart(4, '0')}`,
    ageSeconds: 0,
  };
};

/**
 * One screen of what the console can read from our own data: per chain the head and how far each indexer dataset
 * trails it, and per provider the last check and its error rate over the window. What it cannot read yet (queue
 * depth, provider budgets) is listed as unavailable with its reason, never as zero. Read-only: no change, no step-up.
 */
export function registerHealth(
  app: FastifyInstance,
  deps: { readonly store: HealthStore; readonly now: () => Date; readonly settings: () => HealthSettings },
): void {
  app.get('/health', async () => {
    const now = deps.now();
    const { staleAfterSeconds, windowHours } = deps.settings();
    const [chains, rpc] = await Promise.all([deps.store.chains(), deps.store.rpc(now, windowHours)]);
    return {
      asOf: now.toISOString(),
      chains: chains.map((chain) => {
        const head = chain.head?.latestBlock;
        return {
          chain: chain.slug,
          head:
            chain.head && head !== null && head !== undefined
              ? read(head.toString(), chain.head.updatedAt, now, staleAfterSeconds)
              : UNAVAILABLE('the chain has no head yet'),
          datasets: chain.cursors.map((cursor) => ({
            dataset: cursor.dataset,
            cursorBlock: cursor.cursorBlock.toString(),
            lagBlocks:
              head === null || head === undefined
                ? UNAVAILABLE('the chain has no head yet')
                : read(
                    (head > cursor.cursorBlock ? head - cursor.cursorBlock : 0n).toString(),
                    cursor.updatedAt,
                    now,
                    staleAfterSeconds,
                  ),
          })),
        };
      }),
      providers: rpc.map((row) => ({
        chain: chains.find((chain) => chain.chainNo === row.chainNo)?.slug ?? String(row.chainNo),
        provider: row.provider,
        latencyMs:
          row.latencyMs === null
            ? UNAVAILABLE('the last check failed')
            : read(row.latencyMs, row.checkedAt, now, staleAfterSeconds),
        errorRate: errorRate(row.requests, row.errors),
        requests: row.requests.toString(),
        errors: row.errors.toString(),
      })),
      windowHours,
      queues: UNAVAILABLE('queue depth is held in the queue Redis, which the console does not read yet'),
      providerBudgets: UNAVAILABLE('provider budgets are held in the cache Redis, which the console does not read yet'),
    };
  });
}
