import type { Header } from '@invictus/chains';

/**
 * The first block whose time is at or after `time`, found by bisection over block times, which never decrease: about
 * log2(head) header reads. A time past the head's gives the block after it, a time at or before genesis gives 0.
 */
export async function firstBlockAt(
  time: number,
  head: Header,
  headerAt: (block: number) => Promise<Header>,
): Promise<number> {
  if (time > head.timestamp) return head.number + 1;
  let low = 0;
  let high = head.number;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((await headerAt(middle)).timestamp >= time) high = middle;
    else low = middle + 1;
  }
  return low;
}
