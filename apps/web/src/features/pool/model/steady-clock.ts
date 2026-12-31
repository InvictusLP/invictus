/** A clock set back by less than this is a small correction, and is followed. */
const SET_BACK_MS = 1000;

/**
 * The device's clock in milliseconds, kept going when it is set back, to count how long something took. It is held
 * against the time since the page opened, which nobody can set but which may stand still while the device sleeps: the
 * sleep is on the clock, so it still counts.
 */
export function createSteadyClock(clock = () => Date.now(), elapsed = () => performance.now()) {
  let ahead = clock() - elapsed();
  let setBack = 0;
  return () => {
    const now = clock();
    const next = now - elapsed();
    if (ahead - next >= SET_BACK_MS) setBack += ahead - next;
    ahead = next;
    return now + setBack;
  };
}

export const steadyNow = createSteadyClock();
