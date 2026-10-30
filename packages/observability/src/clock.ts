/** Time as a dependency, so a test fixes it. */
export type Clock = { readonly now: () => number };

/** Milliseconds since the epoch from the system clock. */
export const systemClock: Clock = { now: () => Date.now() };
