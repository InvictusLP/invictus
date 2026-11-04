import { createHeaderRing, type MulticallLimits, multicall, readHead, type Transport } from '@invictus/chains';
import type { InvictusEnv } from '@invictus/contracts/internal';
import type { LivePort } from '@invictus/data';
import { type DB, readPoolTargets } from '@invictus/db';
import type { Kysely } from 'kysely';
import { holdLease, type LeaseTiming } from '../../lease.ts';
import type { Handlers, Queues } from '../../queues.ts';
import { type RefreshDeps, type RefreshReport, refreshOnce } from './run.ts';

/** Reads the members of a chain at its head block in Multicalls pinned to that block. */
export function pinnedReader(transport: Transport, limits: () => MulticallLimits): RefreshDeps['read'] {
  const ring = createHeaderRing(8);
  return async (members) => {
    const head = await readHead(transport, 'live', ring);
    return { block: head.number, results: await multicall(transport, 'live', members, limits(), head.number) };
  };
}

export type RefreshJobOptions = Readonly<{
  db: Kysely<DB>;
  live: LivePort;
  env: InvictusEnv;
  queues: Queues;
  /** How each chain this process refreshes is read, by CAIP-2 id. */
  readers: ReadonlyMap<string, RefreshDeps['read']>;
  settings: () => RefreshDeps['settings'] & Readonly<{ tick_ms: number }>;
  lease: () => LeaseTiming;
  holder: string;
  now: () => number;
  onReport: (chain: string, report: RefreshReport) => void;
  onError: (error: unknown) => void;
}>;

/**
 * The `refresh` job: one pass per chain per tick, under the chain's lease. The pass's report goes to `onReport`, so a
 * chain that falls behind (overdue or abandoned members) is seen.
 */
export function createRefresh(options: RefreshJobOptions) {
  const { db, readers, settings } = options;

  const handler: NonNullable<Handlers['refresh']> = async ({ chain }, { signal }) => {
    const read = readers.get(chain);
    if (!read) return;
    const key = { kind: 'refresh', scope: chain, holder: options.holder } as const;
    const lease = await holdLease(db, key, options.lease(), options.onError);
    if (!lease) return;
    try {
      const stop = AbortSignal.any([lease.signal, signal]);
      const report = await refreshOnce({
        live: options.live,
        env: options.env,
        chain,
        settings: settings(),
        now: options.now,
        targets: (ids) => readPoolTargets(db, ids),
        read: (members) => {
          stop.throwIfAborted();
          return read(members);
        },
      });
      options.onReport(chain, report);
    } finally {
      await lease.release().catch(options.onError);
    }
  };

  return {
    handler,
    schedule: async () => {
      for (const chain of readers.keys())
        await options.queues.schedule('refresh', { chain, tick: 0 }, settings().tick_ms);
    },
  };
}
