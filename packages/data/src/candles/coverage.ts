/** Buckets a writer covers: `from` inclusive, `to` exclusive, Unix seconds. */
export type Range = Readonly<{ from: number; to: number }>;

/** The first index whose range ends at or after `time`, or `ranges.length`. */
function firstEndingAtOrAfter(ranges: readonly Range[], time: number): number {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((ranges[mid] as Range).to < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Adds a range to sorted, disjoint, non-touching ranges; overlapping and touching ranges merge into one. Search is
 * O(log n); the result is a new array, so building it is O(n).
 */
export function addRange(ranges: readonly Range[], range: Range): Range[] {
  if (!(range.from < range.to)) throw new RangeError('an empty range');
  const start = firstEndingAtOrAfter(ranges, range.from);
  let end = start;
  let from = range.from;
  let to = range.to;
  while (end < ranges.length && (ranges[end] as Range).from <= to) {
    from = Math.min(from, (ranges[end] as Range).from);
    to = Math.max(to, (ranges[end] as Range).to);
    end += 1;
  }
  return [...ranges.slice(0, start), { from, to }, ...ranges.slice(end)];
}

/** The parts of `ranges` that no range of `cut` covers. Both sorted and disjoint. O(n + m). */
export function subtractRanges(ranges: readonly Range[], cut: readonly Range[]): Range[] {
  const out: Range[] = [];
  let j = 0;
  for (const range of ranges) {
    let from = range.from;
    while (j < cut.length && (cut[j] as Range).to <= from) j += 1;
    let k = j;
    while (k < cut.length && (cut[k] as Range).from < range.to) {
      const piece = cut[k] as Range;
      if (piece.from > from) out.push({ from, to: piece.from });
      from = Math.max(from, piece.to);
      k += 1;
    }
    if (from < range.to) out.push({ from, to: range.to });
  }
  return out;
}

export function covers(ranges: readonly Range[], time: number): boolean {
  const i = firstEndingAtOrAfter(ranges, time + 1);
  const range = ranges[i];
  return range !== undefined && range.from <= time;
}

/** A bucket with no candle: `no_trades` inside the covered range (the writer looked and saw none), else `missing`. */
export const gapKind = (ranges: readonly Range[], bucket: number): 'no_trades' | 'missing' =>
  covers(ranges, bucket) ? 'no_trades' : 'missing';
