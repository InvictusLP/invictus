import type { Clock } from '../../src/engine/runtime/supervisor.ts';
import type { Rng } from './rng.ts';

type Timer = { at: number; order: number; wake: () => void };

/** A virtual clock: time moves only when `advance` runs the due timers, in order of time then of creation. */
export function createClock(rng: Rng): Clock & { advance(ms: number): Promise<void> } {
  let time = 0;
  let order = 0;
  const timers: Timer[] = [];
  return {
    now: () => time,
    random: rng.next,
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        const cancel = () => {
          const index = timers.indexOf(timer);
          if (index !== -1) timers.splice(index, 1);
          resolve();
        };
        const timer: Timer = {
          at: time + ms,
          order: order++,
          wake: () => {
            signal.removeEventListener('abort', cancel);
            resolve();
          },
        };
        timers.push(timer);
        signal.addEventListener('abort', cancel, { once: true });
      }),
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve)); // let woken code run to its next await
        const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.order - b.order)[0];
        if (due === undefined) break;
        timers.splice(timers.indexOf(due), 1);
        time = Math.max(time, due.at);
        due.wake();
      }
      time = end;
    },
  };
}
