import type { Header, HeaderRing } from '@invictus/chains';
import type { Range } from './plan.ts';

/**
 * The header of every block of the range, in order: from the ring when held, otherwise read, at most `concurrency`
 * at a time. Each read puts its header in the ring, so the range must fit in it.
 */
export async function headersOf(
  range: Range,
  ring: HeaderRing,
  readHeader: (number: number) => Promise<Header>,
  concurrency: number,
): Promise<Header[]> {
  const missing: number[] = [];
  for (let n = range.from; n <= range.to; n++) if (ring.get(n) === undefined) missing.push(n);
  for (let i = 0; i < missing.length; i += concurrency)
    await Promise.all(missing.slice(i, i + concurrency).map((n) => readHeader(n)));
  const headers: Header[] = [];
  for (let n = range.from; n <= range.to; n++) {
    const header = ring.get(n);
    if (header === undefined) throw new Error(`header ${n} left the ring: the range is wider than the ring`);
    headers.push(header);
  }
  return headers;
}
