import type { Clock } from '@invictus/observability';

export type BreakerOptions = { readonly failureThreshold: number; readonly openMs: number };

export type Breaker = {
  /** False while open. Once `openMs` has passed, one trial call is let through at a time. */
  readonly allow: () => boolean;
  readonly success: () => void;
  /** Counts a fault; returns true when this one opened the breaker. */
  readonly failure: () => boolean;
  /** Closes the endpoint for `ms` without counting a fault: a rate limit, a missing method. */
  readonly shed: (ms: number) => void;
};

/** Opens after `failureThreshold` consecutive faults and fails back by itself through its trial call. */
export function createBreaker({ failureThreshold, openMs }: BreakerOptions, clock: Clock): Breaker {
  let failures = 0;
  let openUntil = 0;
  let trial = false;
  return {
    allow() {
      if (clock.now() < openUntil) return false;
      if (failures < failureThreshold) return true;
      if (trial) return false;
      trial = true;
      return true;
    },
    success() {
      failures = 0;
      openUntil = 0;
      trial = false;
    },
    failure() {
      failures += 1;
      trial = false;
      if (failures < failureThreshold) return false;
      openUntil = clock.now() + openMs;
      return true;
    },
    shed(ms) {
      trial = false;
      openUntil = Math.max(openUntil, clock.now() + ms);
    },
  };
}
