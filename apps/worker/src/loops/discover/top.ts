/** Compares two decimal texts (`-12.5`, `0.003`, `42`), without a float: sign, then integer part, then fraction. */
export function compareDecimal(a: string, b: string): number {
  const negative = (text: string) => text.startsWith('-');
  if (negative(a) !== negative(b)) return negative(a) ? -1 : 1;
  const flip = negative(a) ? -1 : 1;
  const split = (text: string): [string, string] => {
    const [whole = '', fraction = ''] = text.replace(/^-/, '').split('.');
    return [whole.replace(/^0+(?=\d)/, ''), fraction.replace(/0+$/, '')];
  };
  const [aw, af] = split(a);
  const [bw, bf] = split(b);
  if (aw.length !== bw.length) return (aw.length < bw.length ? -1 : 1) * flip;
  if (aw !== bw) return (aw < bw ? -1 : 1) * flip;
  const width = Math.max(af.length, bf.length);
  const [ap, bp] = [af.padEnd(width, '0'), bf.padEnd(width, '0')];
  return ap === bp ? 0 : (ap < bp ? -1 : 1) * flip;
}

export type Ranked = Readonly<{ value: string; id: string }>;

/** The order of a list: larger value first, the smaller pool id first among equal values, as the list's own query does. */
const before = (a: Ranked, b: Ranked): boolean => {
  const c = compareDecimal(a.value, b.value);
  return c !== 0 ? c > 0 : BigInt(a.id) < BigInt(b.id);
};

/**
 * The `k` first of what is offered under `before`, kept in a heap whose root is the worst of them: an offer costs
 * O(log k) and nothing is held beyond `k`, so a pass over n pools is O(n log k) in time and O(k) in memory.
 */
export function topK(k: number) {
  if (!Number.isSafeInteger(k) || k < 1) throw new RangeError('k is a positive integer');
  const heap: Ranked[] = [];
  const worse = (i: number, j: number) => before(heap[j] as Ranked, heap[i] as Ranked);
  const swap = (i: number, j: number) => ([heap[i], heap[j]] = [heap[j] as Ranked, heap[i] as Ranked]);
  const up = (from: number) => {
    for (let i = from; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (!worse(i, parent)) break;
      swap(i, parent);
      i = parent;
    }
  };
  const down = (from: number) => {
    for (let i = from; ; ) {
      let worst = i;
      for (const child of [2 * i + 1, 2 * i + 2]) if (child < heap.length && worse(child, worst)) worst = child;
      if (worst === i) return;
      swap(i, worst);
      i = worst;
    }
  };
  return {
    offer(item: Ranked): void {
      if (heap.length < k) {
        heap.push(item);
        up(heap.length - 1);
      } else if (before(item, heap[0] as Ranked)) {
        heap[0] = item;
        down(0);
      }
    },
    /** The kept items, first to last. */
    result: (): Ranked[] => [...heap].sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0)),
  };
}
