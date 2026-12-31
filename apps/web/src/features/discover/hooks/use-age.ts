import { useCallback, useSyncExternalStore } from 'react';
import { formatAgePair } from '@/lib/format';

const everySecond = (tick: () => void) => {
  const timer = window.setInterval(tick, 1000);
  return () => window.clearInterval(timer);
};

const never = () => () => {};

/**
 * The age of what was created at `at`, moving on by itself. It is counted to the device's clock, held to be no earlier
 * than `known`, the latest time the server gave: the time of an answer is when its figures were stored, which can be
 * hours ago. The text is the state, so a cell is drawn again only when its text changes.
 */
export function useAge(at: number | null, known: number) {
  const read = useCallback(
    () => (at === null ? null : formatAgePair(Math.max(Math.floor(Date.now() / 1000), known) - at)),
    [at, known],
  );
  return useSyncExternalStore(at === null ? never : everySecond, read, read);
}
