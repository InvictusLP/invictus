import type { ChainId } from '@invictus/core';
import type { RuntimeSettings } from './settings.ts';

/** Time and randomness as parameters, so a run replays from its seed. */
export type Clock = Readonly<{
  now(): number;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** In [0, 1). */
  random(): number;
}>;

/** Runs one chain until `signal` aborts (returns) or it fails (throws). */
export type Runner = (chain: ChainId, signal: AbortSignal) => Promise<void>;

export type SupervisorOptions = Readonly<{
  chain: ChainId;
  run: Runner;
  clock: Clock;
  settings: () => RuntimeSettings;
  onCrash: (event: { error: unknown; restartInMs: number }) => void;
  /** Called once when the crash limit is reached; the chain is not restarted. */
  onHalt: (event: { error: unknown }) => void;
}>;

/**
 * Keeps one chain's runner alive: each run has its own abort signal; a crash restarts it after
 * `random(min, previous × factor)` capped at the maximum, and `crashLimit` crashes within `crashWindowMs` halt the
 * chain instead. Resolves `stopped` when `signal` aborts, `halted` on a crash loop.
 */
export async function supervise(options: SupervisorOptions, signal: AbortSignal): Promise<'stopped' | 'halted'> {
  const { chain, run, clock, settings, onCrash, onHalt } = options;
  let previous = settings().backoffMinMs;
  const crashes: number[] = [];

  while (!signal.aborted) {
    const runSignal = new AbortController();
    const stop = () => runSignal.abort();
    signal.addEventListener('abort', stop, { once: true });
    const startedAt = clock.now();
    let error: unknown;
    try {
      await run(chain, runSignal.signal);
      error = new Error('runner returned without being stopped');
    } catch (thrown) {
      error = thrown;
    } finally {
      signal.removeEventListener('abort', stop);
      runSignal.abort();
    }
    if (signal.aborted) return 'stopped';

    const now = clock.now();
    const limits = settings();
    if (now - startedAt >= limits.healthyMs) {
      previous = limits.backoffMinMs;
      crashes.length = 0;
    }
    crashes.push(now);
    if (crashes.length > limits.crashLimit) crashes.splice(0, crashes.length - limits.crashLimit);
    const oldest = crashes[0] ?? now;
    if (crashes.length === limits.crashLimit && now - oldest <= limits.crashWindowMs) {
      onHalt({ error });
      return 'halted';
    }

    const upper = Math.max(limits.backoffMinMs, previous * limits.backoffFactor);
    previous = Math.min(
      limits.backoffMaxMs,
      Math.floor(limits.backoffMinMs + clock.random() * (upper - limits.backoffMinMs)),
    );
    onCrash({ error, restartInMs: previous });
    await clock.sleep(previous, signal);
  }
  return 'stopped';
}
