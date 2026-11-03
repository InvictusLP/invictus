import type { Clock } from './supervisor.ts';

/**
 * Waits for every runner to finish its batch and stop, up to `timeoutMs`. Whatever has not finished is safe to
 * repeat (writes are idempotent), so a timeout reports `drained: false` instead of waiting on.
 */
export async function drain(
  running: readonly Promise<unknown>[],
  timeoutMs: number,
  clock: Pick<Clock, 'sleep'>,
): Promise<{ drained: boolean }> {
  const expired = new AbortController();
  const timeout = clock.sleep(timeoutMs, expired.signal).then(() => 'timeout' as const);
  const done = Promise.allSettled(running).then(() => 'done' as const);
  const outcome = await Promise.race([done, timeout]);
  expired.abort();
  return { drained: outcome === 'done' };
}
