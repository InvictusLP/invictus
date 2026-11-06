import { setTimeout as sleep } from 'node:timers/promises';
import type { Clock } from './supervisor.ts';

/** Wall time, timers that end at once when their signal aborts, and `Math.random`. */
export const wallClock: Clock = {
  now: () => Date.now(),
  random: Math.random,
  // An aborted wait is a wait that ended, not an error: the caller looks at its own signal.
  sleep: (ms, signal) =>
    sleep(ms, undefined, { signal }).catch((error: unknown) => {
      if ((error as { name?: string }).name !== 'AbortError') throw error;
    }),
};
