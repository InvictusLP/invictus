/** A block whose hash we stored: the batch's tip, or a block that holds rows. */
export type CommittedBlock = Readonly<{ height: number; hash: string }>;

export type Committed = Readonly<{
  /** Notes a block of the batch just flushed; heights rise, and a height held already is replaced. */
  record(height: number, hash: string): void;
  /** Forgets every block above `height`: the chain rolled back to it. */
  truncate(height: number): void;
  /** The blocks we may compare with the chain, highest first, never more than `forkBound + 1`. */
  newestFirst(): readonly CommittedBlock[];
}>;

/**
 * The hashes of the recent blocks we committed, bounded by the fork bound: a block more than `forkBound` below the
 * newest can no longer be the fork point, so it is dropped. A block that held no rows and was not a batch tip is never
 * recorded, which is what keeps the fork search from calling an unverified block canonical.
 */
export function createCommitted(forkBound: number): Committed {
  if (!Number.isSafeInteger(forkBound) || forkBound < 1) throw new RangeError('forkBound must be a positive integer');
  const blocks: CommittedBlock[] = [];
  return {
    record(height, hash) {
      const last = blocks.at(-1);
      if (last !== undefined && height < last.height) throw new RangeError(`block ${height} is below ${last.height}`);
      if (last?.height === height) blocks.pop();
      blocks.push({ height, hash });
      let stale = 0;
      while ((blocks[stale] as CommittedBlock).height < height - forkBound) stale++;
      if (stale > 0) blocks.splice(0, stale);
    },
    truncate(height) {
      while (blocks.length > 0 && (blocks.at(-1) as CommittedBlock).height > height) blocks.pop();
    },
    newestFirst: () => [...blocks].reverse(),
  };
}
