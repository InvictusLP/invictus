import {
  acquireLease,
  type CheckpointKey,
  type DB,
  getCheckpoint,
  type LeaseKey,
  moveCheckpoint,
  releaseLease,
  renewLease,
} from '@invictus/db';
import type { Kysely } from 'kysely';
import type { RuntimeSettings } from './settings.ts';
import type { Clock } from './supervisor.ts';

/** One chain's ownership row. The database clock decides when it lapses; the local clock only decides to stop early. */
export type LeasePort = Readonly<{
  /** Takes the lease when it is free or lapsed. */
  acquire(ttlMs: number): Promise<boolean>;
  /** Extends it; false once it lapsed or another process took it. */
  renew(ttlMs: number): Promise<boolean>;
  release(): Promise<void>;
}>;

export const databaseLease = (db: Kysely<DB>, key: LeaseKey): LeasePort => ({
  acquire: (ttlMs) => acquireLease(db, key, ttlMs),
  renew: (ttlMs) => renewLease(db, key, ttlMs),
  release: () => releaseLease(db, key),
});

/**
 * The first thing a new holder does: moves the checkpoint's revision once without moving the cursor, so a writer that
 * read the checkpoint before the takeover and froze across it fails its next flush with `CasError`. Returns the
 * checkpoint to continue from; a checkpoint that does not exist yet is a start-up error.
 */
export async function takeCheckpoint(
  db: Kysely<DB>,
  key: CheckpointKey,
): Promise<Readonly<{ block: bigint; hash: Buffer | null; revision: bigint }>> {
  const held = await getCheckpoint(db, key);
  if (held === undefined) throw new Error(`checkpoint ${key.chainNo}/${key.dataset} does not exist`);
  const [block, expect] = [BigInt(held.cursor_block), BigInt(held.revision)];
  await moveCheckpoint(db, key, { expect, block, hash: held.cursor_hash });
  return { block, hash: held.cursor_hash, revision: expect + 1n };
}

export type LeaseOutcome = 'released' | 'lost';

/**
 * Waits for the lease (another process may hold it and stand by here), then runs `work` while it is held. `work` gets
 * a signal that aborts when `signal` does or when the lease is lost: a renewal answered "not yours", or no renewal
 * confirmed for `leaseStopMs` of the local clock, which also covers a renewal that hangs. A runner that stops then
 * cannot be the one a later holder races, because the database lapses the lease only `leaseTtlMs` after the last
 * renewal.
 */
export async function withLease(
  port: LeasePort,
  clock: Clock,
  settings: () => RuntimeSettings,
  signal: AbortSignal,
  work: (owned: AbortSignal) => Promise<void>,
): Promise<LeaseOutcome> {
  let confirmedAt: number;
  for (;;) {
    const { leaseTtlMs, leaseRenewMs } = settings();
    const asked = clock.now();
    if (await port.acquire(leaseTtlMs)) {
      // Stopped while the acquire was in flight: nothing has started, so give the lease back and leave.
      if (signal.aborted) {
        await port.release().catch(() => undefined);
        return 'released';
      }
      confirmedAt = asked;
      break;
    }
    await clock.sleep(leaseRenewMs, signal);
    if (signal.aborted) return 'released';
  }

  const owned = new AbortController();
  const stop = () => owned.abort();
  signal.addEventListener('abort', stop, { once: true });
  let lost = false;
  const lose = () => {
    lost = true;
    owned.abort();
  };
  let failed = false;
  const renewing = (async () => {
    while (!owned.signal.aborted) {
      const { leaseRenewMs, leaseStopMs: stopAfter } = settings();
      const remaining = Math.max(0, confirmedAt + stopAfter - clock.now());
      // Never sleep past the stop time; after a failure ask again at half the interval, so the retry has time to answer.
      await clock.sleep(Math.min(failed ? leaseRenewMs / 2 : leaseRenewMs, remaining), owned.signal);
      if (owned.signal.aborted) return;
      const { leaseTtlMs, leaseStopMs } = settings();
      const asked = clock.now();
      const waiting = new AbortController();
      const answer = await Promise.race([
        port.renew(leaseTtlMs).then(
          (renewed) => (renewed ? 'renewed' : 'taken'),
          () => 'failed',
        ),
        // Stopping ends the wait too, so a hung renewal does not hold up a shutdown or make it look like a loss.
        clock
          .sleep(Math.max(0, confirmedAt + leaseStopMs - asked), AbortSignal.any([owned.signal, waiting.signal]))
          .then(() => 'late' as const),
      ]);
      waiting.abort();
      if (owned.signal.aborted) return;
      failed = answer === 'failed';
      if (answer === 'renewed') confirmedAt = asked;
      else if (answer === 'taken' || clock.now() - confirmedAt >= leaseStopMs) return lose();
    }
  })();

  try {
    await work(owned.signal);
  } finally {
    signal.removeEventListener('abort', stop);
    owned.abort();
    await renewing;
    // A release that fails costs only the wait for the lease to lapse; it must not hide the reason `work` ended.
    await port.release().catch(() => undefined);
  }
  return lost ? 'lost' : 'released';
}
