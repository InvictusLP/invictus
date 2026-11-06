import { LRUCache } from 'lru-cache';

/**
 * Addresses a verification found foreign, each remembered for a fixed time and at most `cap` at a time; the oldest
 * goes first. The time is fixed at insert and a hit does not extend it, so a lookalike is verified again once a day,
 * not never. An entry lives its whole time and is gone after it. `now` is the caller's clock (it must not go backwards).
 */
export type Rejected = Readonly<{
  has(address: string, now: number): boolean;
  add(address: string, now: number): void;
  size(): number;
}>;

export function createRejected(options: { cap: number; ttlMs: number }): Rejected {
  const { cap, ttlMs } = options;
  if (!Number.isSafeInteger(cap) || cap < 1) throw new RangeError('cap must be a positive integer');
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new RangeError('ttlMs must be positive');
  // The cache reads time from the caller's clock, set by each call, so the simulator and replays control it. It takes
  // a start of 0 for none, so its clock runs one millisecond ahead.
  let clock = 0;
  const cache = new LRUCache<string, true>({ max: cap, ttl: ttlMs, ttlResolution: 0, perf: { now: () => clock + 1 } });
  return {
    has(address, now) {
      clock = now;
      return cache.has(address);
    },
    add(address, now) {
      clock = now;
      cache.set(address, true);
    },
    size() {
      cache.purgeStale();
      return cache.size;
    },
  };
}
