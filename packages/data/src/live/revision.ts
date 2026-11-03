const WIDTH = 19;

/** A revision as 19 digits, so equal-length strings order as the numbers do. */
export function padRevision(revision: bigint | number): string {
  if (typeof revision === 'number' && !Number.isSafeInteger(revision))
    throw new RangeError('a numeric revision is a safe integer');
  const value = typeof revision === 'number' ? BigInt(revision) : revision;
  if (value < 0n) throw new RangeError('a revision is not negative');
  const text = value.toString();
  if (text.length > WIDTH) throw new RangeError('a revision has at most 19 digits');
  return text.padStart(WIDTH, '0');
}
