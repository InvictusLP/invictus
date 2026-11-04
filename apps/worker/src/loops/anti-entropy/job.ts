import type { InvictusEnv } from '@invictus/contracts/internal';
import type { LivePort } from '@invictus/data';
import { type DB, insertCheck, readPoolTargets } from '@invictus/db';
import type { Kysely } from 'kysely';
import type { ChainReads } from '../../chain-read.ts';
import { holdLease, type LeaseTiming } from '../../lease.ts';
import type { Handlers, Queues } from '../../queues.ts';
import { type AntiEntropyReport, antiEntropyOnce } from './run.ts';

/** The levels verified on a cadence; `hot` pools are kept within bound by the refresh loop. */
const CADENCE = { warm: 'warm_ms', cooling: 'cooling_ms' } as const;

export type AntiEntropyJobOptions = Readonly<{
  db: Kysely<DB>;
  live: LivePort;
  env: InvictusEnv;
  queues: Queues;
  reads: ReadonlyMap<string, ChainReads>;
  settings: () => Readonly<{ warm_ms: number; cooling_ms: number; batch: number }>;
  lease: () => LeaseTiming;
  holder: string;
  now: () => number;
  onReport: (chain: string, level: string, report: AntiEntropyReport) => void;
  onError: (error: unknown) => void;
}>;

/**
 * The `anti-entropy` job: a tick per level verifies, on each chain and under that chain's lease, the next page of the
 * pools holding the level. A page that ends the level starts it over on the next tick, so every attended pool is
 * verified within a few ticks whatever the level's size.
 */
export function createAntiEntropy(options: AntiEntropyJobOptions) {
  const { db, reads, settings } = options;
  const offsets = new Map<string, number>();

  const handler: NonNullable<Handlers['anti-entropy']> = async ({ level }) => {
    if (level === 'hot') return;
    for (const [chain, read] of reads) {
      const scope = `${level}:${chain}`;
      const lease = await holdLease(
        db,
        { kind: 'anti-entropy', scope, holder: options.holder },
        options.lease(),
        options.onError,
      );
      if (!lease) continue;
      try {
        const { batch } = settings();
        const report = await antiEntropyOnce({
          live: options.live,
          env: options.env,
          chain,
          level,
          offset: offsets.get(scope) ?? 0,
          batch,
          now: options.now,
          signal: lease.signal,
          targets: (ids) => readPoolTargets(db, ids),
          readAt: (members, block) => {
            lease.signal.throwIfAborted();
            return read.at(members, block);
          },
          record: (check, mismatches) => insertCheck(db, check, mismatches),
        });
        // A dropped pass verified nothing, so the next tick tries the same page again.
        if (!report.skipped) offsets.set(scope, report.taken < batch ? 0 : (offsets.get(scope) ?? 0) + report.taken);
        options.onReport(chain, level, report);
      } catch (error) {
        options.onError(error);
      } finally {
        await lease.release().catch(options.onError);
      }
    }
  };

  return {
    handler,
    schedule: async () => {
      for (const [level, key] of Object.entries(CADENCE) as [
        keyof typeof CADENCE,
        (typeof CADENCE)[keyof typeof CADENCE],
      ][])
        await options.queues.schedule('anti-entropy', { level, tick: 0 }, settings()[key]);
    },
  };
}
