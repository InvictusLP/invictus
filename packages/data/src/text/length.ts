/** At most `max` code points, never splitting a surrogate pair. */
export function capLength(text: string, max: number): { text: string; truncated: boolean } {
  if (!Number.isInteger(max) || max < 0) throw new RangeError('Length cap must be a non-negative integer');
  let kept = '';
  let count = 0;
  for (const point of text) {
    if (count === max) return { text: kept, truncated: true };
    kept += point;
    count += 1;
  }
  return { text, truncated: false };
}
