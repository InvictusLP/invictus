/** One look at the provider's `safe` block next to the height this module calls final. */
type SafeObservation = Readonly<{
  /** The provider's `safe` block number. */
  safe: number;
  /** The final height at the head the look was made at; null while the chain is younger than the depth bound. */
  ours: number | null;
  /** The provider's `safe` is lower than the one before: its tag cannot be relied on, which is why it is not used. */
  movedBack: boolean;
}>;

export type DepthFinality = Readonly<{
  /** The highest block that can no longer change at `head`: `head - forkBound`; null while `head` is below the bound. */
  finalAt(head: number): number | null;
  /**
   * Looks at the provider's `safe` block when `recheckMs` has passed since the last look, otherwise returns null. The
   * observation is for metrics and alerts; it never moves `finalAt`. Calls made while a look is under way share it, so
   * answers cannot arrive out of order.
   */
  recheck(head: number, now: number): Promise<SafeObservation | null>;
}>;

/**
 * Finality by depth, for a chain whose provider tags cannot be trusted: a block is final once `forkBound` blocks lie
 * above it. A reorg deeper than `forkBound` is not handled here; the fork search halts the chain.
 */
export function createDepthFinality(options: {
  forkBound: number;
  recheckMs: number;
  readSafe: () => Promise<number>;
}): DepthFinality {
  const { forkBound, recheckMs, readSafe } = options;
  if (!Number.isSafeInteger(forkBound) || forkBound < 1) throw new RangeError('forkBound must be a positive integer');
  if (!Number.isFinite(recheckMs) || recheckMs <= 0) throw new RangeError('recheckMs must be positive');
  const finalAt = (head: number): number | null => (head < forkBound ? null : head - forkBound);
  let lastLook: number | undefined;
  let lastSafe: number | undefined;
  let inflight: Promise<number> | undefined;

  return {
    finalAt,
    async recheck(head, now) {
      if (lastLook !== undefined && now - lastLook < recheckMs) return null;
      if (inflight !== undefined) {
        // Another call is already reading; it reports, this one has nothing new to say.
        await inflight.catch(() => undefined);
        return null;
      }
      inflight = readSafe();
      try {
        const safe = await inflight;
        // Recorded after the read, so a failed read is asked again on the next call.
        lastLook = now;
        const movedBack = lastSafe !== undefined && safe < lastSafe;
        lastSafe = safe;
        return { safe, ours: finalAt(head), movedBack };
      } finally {
        inflight = undefined;
      }
    },
  };
}
