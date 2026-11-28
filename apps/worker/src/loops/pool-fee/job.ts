import type { PoolFeeTarget } from '@invictus/db';
import { type DB, readPoolFeeTargets, writePoolFees } from '@invictus/db';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../../queues.ts';
import { type PoolFeeReport, type PoolFeeSettings, readPoolFeesOnce } from './run.ts';

export type PoolFeeJobOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  /** How each chain this process reads has its pools' fees read, by CAIP-2 id. */
  readers: ReadonlyMap<string, (targets: readonly PoolFeeTarget[]) => Promise<readonly (bigint | undefined)[]>>;
  settings: () => PoolFeeSettings & Readonly<{ tick_ms: number }>;
  now: () => number;
  onReport: (report: PoolFeeReport) => void;
}>;

/** The protocol whose pools the job reads: Aerodrome's factory states each pool's fee and the unit is verified. */
const PROTOCOL = 'aerodrome';

/**
 * The `pool-fee` job: a tick per chain reads the fee Aerodrome's factory states for the next pools whose fee is missing
 * or stale, so their swaps can be quoted. The factory's fee can change with no event (its global fee is a setting),
 * which is why a stored fee expires and is read again. Safe at any replica count: a newer observation replaces an older.
 */
export function createPoolFee(options: PoolFeeJobOptions) {
  const { db, readers, settings } = options;
  const cursors = new Map<string, string>();

  const handler: NonNullable<Handlers['pool-fee']> = async ({ chain }) => {
    const read = readers.get(chain);
    if (!read) return;
    const report = await readPoolFeesOnce({
      chain,
      settings: settings(),
      now: options.now,
      cursor: cursors.get(chain) ?? '0',
      next: (after, staleBefore, limit) => readPoolFeeTargets(db, chain, PROTOCOL, after, staleBefore, limit),
      read,
      write: (fees, observedAt) => writePoolFees(db, fees, observedAt),
    });
    cursors.set(chain, report.cursor);
    if (report.taken > 0) options.onReport(report);
  };

  return {
    handler,
    schedule: async () => {
      for (const chain of readers.keys())
        await options.queues.schedule('pool-fee', { chain, tick: 0 }, settings().tick_ms);
    },
  };
}
