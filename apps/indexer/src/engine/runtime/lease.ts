import { acquireLease, type DB, type LeaseKey, releaseLease, renewLease } from '@invictus/db';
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
  const renewing = (async () => {
    while (!owned.signal.aborted) {
      await clock.sleep(settings().leaseRenewMs, owned.signal);
      if (owned.signal.aborted) return;
      const { leaseTtlMs, leaseStopMs } = settings();
      const asked = clock.now();
      const waiting = new AbortController();
      const answer = await Promise.race([
        port.renew(leaseTtlMs).then(
          (renewed) => (renewed ? 'renewed' : 'taken'),
          () => 'failed',
        ),
        clock.sleep(Math.max(0, confirmedAt + leaseStopMs - asked), waiting.signal).then(() => 'late' as const),
      ]);
      waiting.abort();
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
