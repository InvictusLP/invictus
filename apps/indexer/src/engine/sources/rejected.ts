/**
 * Addresses a verification found foreign, each remembered for a fixed time and at most `cap` at a time. The time is
 * fixed at insert, so insertion order is expiry order and an expired entry is found at the front: every operation is
 * amortised O(1). A hit does not extend the entry, so a lookalike is verified again once a day, not never. `now` must
 * not go backwards.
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
  const expiresAt = new Map<string, number>();

  const dropExpired = (now: number): void => {
    for (const [address, at] of expiresAt) {
      if (at > now) return;
      expiresAt.delete(address);
    }
  };

  return {
    has(address, now) {
      dropExpired(now);
      return expiresAt.has(address);
    },
    add(address, now) {
      dropExpired(now);
      expiresAt.delete(address);
      for (const oldest of expiresAt.keys()) {
        if (expiresAt.size < cap) break;
        expiresAt.delete(oldest);
      }
      expiresAt.set(address, now + ttlMs);
    },
    size: () => expiresAt.size,
  };
}
