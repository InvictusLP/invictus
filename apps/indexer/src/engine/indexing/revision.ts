const POSITION_LIMIT = 2n ** 32n;

/** The chain stopped fitting its revision: the split must be re-chosen, never wrapped. */
export class RevisionOverflow extends Error {
  constructor(height: number, position: number) {
    super(`revision overflow at block ${height}, position ${position}`);
    this.name = 'RevisionOverflow';
  }
}

/** `height * 2^32 + position`: one number that orders a chain's events and is the same on every read of a block. */
export function revisionOf(height: number, position: number): bigint {
  if (!Number.isSafeInteger(height) || height < 0 || !Number.isSafeInteger(position) || position < 0)
    throw new RangeError('height and position must be non-negative integers');
  if (BigInt(position) >= POSITION_LIMIT) throw new RevisionOverflow(height, position);
  return BigInt(height) * POSITION_LIMIT + BigInt(position);
}
