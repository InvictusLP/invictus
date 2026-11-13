import { type LeasePort, withLease } from '../../engine/runtime/lease.ts';
import type { RuntimeSettings } from '../../engine/runtime/settings.ts';
import type { Clock, Runner } from '../../engine/runtime/supervisor.ts';
import type { SolanaSettings } from './settings.ts';
import { type AccountChange, createAccountTail, type TailRead, type TailState } from './tail.ts';

/** What a running Solana chain reports; the composition root turns these into logs and metrics. */
export type SolanaEvent =
  | Readonly<{ type: 'state'; from: TailState; to: TailState }>
  | Readonly<{ type: 'poll'; slot: number | undefined; changed: number; watched: number; dropped: number }>
  | Readonly<{ type: 'refused'; pool: string; count: number; reason: string }>
  | Readonly<{ type: 'gap'; pool: string }>
  | Readonly<{ type: 'unresolved'; pool: string; attempts: number }>
  | Readonly<{ type: 'depth-unavailable'; pool: string; reason: string }>
  | Readonly<{ type: 'depth-failed'; error: unknown }>
  | Readonly<{ type: 'failed'; error: unknown }>;

export type SolanaRunnerDeps = Readonly<{
  lease: LeasePort;
  clock: Clock;
  read: TailRead;
  /** The pool and array accounts to follow, hottest first; asked again every `refreshMs`. */
  watched: () => Promise<readonly string[]>;
  /**
   * Takes the accounts that changed, with the slot each was read at. It must be idempotent (a retry or a replay writes
   * the same rows); a failure ends the run and the supervisor restarts it, so nothing is dropped silently.
   */
  apply: (changes: readonly AccountChange[], signal: AbortSignal) => Promise<void>;
  settings: Readonly<{
    runtime: () => RuntimeSettings;
    solana: () => SolanaSettings;
    refreshMs: () => number;
  }>;
  report: (event: SolanaEvent) => void;
}>;

/**
 * One Solana chain under its lease: follows the watched accounts, hands every change to `apply` and reports when the
 * tail turns degraded or recovers. A failed read is reported and retried on the next poll; a failed `apply` throws.
 * It ends when the signal aborts or the lease is lost.
 */
export function createSolanaRunner(deps: SolanaRunnerDeps): Runner {
  const { clock, report, settings } = deps;
  return async (_chain, signal) => {
    await withLease(deps.lease, clock, settings.runtime, signal, async (owned) => {
      const tail = createAccountTail({ read: deps.read, settings: settings.solana });
      let dropped = 0;
      let watched = 0;
      let refreshedAt = Number.NEGATIVE_INFINITY;
      while (!owned.aborted) {
        if (clock.now() - refreshedAt >= settings.refreshMs()) {
          const keys = await deps.watched();
          watched = keys.length;
          dropped = tail.watch(keys);
          refreshedAt = clock.now();
        }
        const before = tail.state();
        const polled = await tail.poll();
        if (owned.aborted) return;
        if (polled.state !== before) report({ type: 'state', from: before, to: polled.state });
        if (polled.failure !== undefined) report({ type: 'failed', error: polled.failure });
        if (polled.changed.length > 0) await deps.apply(polled.changed, owned);
        report({ type: 'poll', slot: polled.slot, changed: polled.changed.length, watched, dropped });
        await clock.sleep(settings.solana().pollMs, owned);
      }
    });
  };
}
