import { acquireLease, type DB, type LeaseKey, releaseLease, renewLease } from '@invictus/db';
import type { Kysely } from 'kysely';

export type LeaseTiming = Readonly<{ ttl_ms: number; renew_ms: number; drain_ms: number }>;

export type HeldLease = Readonly<{
  /** Aborts when the lease is lost, or when `drain_ms` pass without a renewal: the holder must stop at once. */
  signal: AbortSignal;
  release: () => Promise<void>;
}>;

/**
 * Takes the lease and keeps it renewed every `renew_ms`. The holder is fenced by time, not by trust in its own
 * clock: a renewal that answers false, fails, or does not finish within `drain_ms` of the last success aborts the
 * signal, counted from the start of the last successful request, which is before the database lets another holder take
 * over (`drain_ms < ttl_ms`). Undefined when another
 * holder has it.
 */
export async function holdLease(
  db: Kysely<DB>,
  key: LeaseKey,
  timing: LeaseTiming,
  onError: (error: unknown) => void,
): Promise<HeldLease | undefined> {
  // Timed from the start of the request: the database set the expiry somewhere inside the call, never before it.
  const acquiring = performance.now();
  if (!(await acquireLease(db, key, timing.ttl_ms))) return undefined;
  const controller = new AbortController();
  let stopped = false;
  let drain: NodeJS.Timeout;
  let renew: NodeJS.Timeout | undefined;
  const lose = (reason: string) => {
    stopped = true;
    clearTimeout(drain);
    clearTimeout(renew);
    controller.abort(new Error(`lease ${key.kind}/${key.scope} lost: ${reason}`));
  };
  const armDrain = (since: number) => {
    clearTimeout(drain);
    drain = setTimeout(() => lose('not renewed in time'), Math.max(0, since + timing.drain_ms - performance.now()));
  };
  // Renewals start `renew_ms` apart, counted from the start of the previous request, so one round trip (not two)
  // has to fit between `renew_ms` and `drain_ms`.
  const scheduleRenew = (since: number) => {
    renew = setTimeout(
      async () => {
        const asked = performance.now();
        try {
          if (!(await renewLease(db, key, timing.ttl_ms))) return lose('taken or lapsed');
          if (stopped) return;
          armDrain(asked);
        } catch (error) {
          // The drain timer is still running; a renewal that keeps failing ends in `lose`.
          onError(error);
        }
        if (!stopped) scheduleRenew(asked);
      },
      Math.max(0, since + timing.renew_ms - performance.now()),
    );
  };
  armDrain(acquiring);
  scheduleRenew(performance.now());
  return {
    signal: controller.signal,
    release: async () => {
      stopped = true;
      clearTimeout(drain);
      clearTimeout(renew);
      await releaseLease(db, key);
    },
  };
}

/**
 * Runs `work` while holding the lease and starts over when it ends or the lease is lost; while another process holds
 * it, tries again every `renew_ms`. Returns when `stop` aborts.
 */
export async function runLeased(
  db: Kysely<DB>,
  key: LeaseKey,
  timing: LeaseTiming,
  work: (signal: AbortSignal) => Promise<void>,
  stop: AbortSignal,
  onError: (error: unknown) => void,
): Promise<void> {
  while (!stop.aborted) {
    let lease: HeldLease | undefined;
    try {
      lease = await holdLease(db, key, timing, onError);
      if (lease) await work(AbortSignal.any([lease.signal, stop]));
    } catch (error) {
      onError(error);
    } finally {
      await lease?.release().catch(onError);
    }
    if (stop.aborted) return;
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.removeEventListener('abort', done);
        resolve(undefined);
      };
      const timer = setTimeout(done, timing.renew_ms);
      stop.addEventListener('abort', done, { once: true });
    });
  }
}
