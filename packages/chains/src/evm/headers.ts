/** `timestamp` is the header's own time in seconds. */
export type Header = {
  readonly number: number;
  readonly hash: string;
  /** The hash of the block before it: what links a range to the checkpoint and tells a reorg. */
  readonly parentHash: string;
  readonly logsBloom: string;
  readonly timestamp: number;
};

/**
 * The last `size` headers added: what a log answer is checked against without another call. Eviction follows insertion
 * order, so a head read ahead of a range being read leaves first and never pushes out the range's own headers.
 */
export type HeaderRing = {
  readonly add: (header: Header) => void;
  readonly get: (number: number) => Header | undefined;
  /** The highest block number seen, or undefined before the first header. */
  readonly head: () => number | undefined;
  /** Forgets every header from `number` up: those blocks were reorged away and must be read again. */
  readonly forgetFrom: (number: number) => void;
};

export function createHeaderRing(size = 256): HeaderRing {
  const headers = new Map<number, Header>();
  let head: number | undefined;
  return {
    add(header) {
      headers.delete(header.number);
      headers.set(header.number, header);
      if (head === undefined || header.number > head) head = header.number;
      for (const oldest of headers.keys()) {
        if (headers.size <= size) break;
        headers.delete(oldest);
      }
    },
    get: (number) => headers.get(number),
    head: () => head,
    forgetFrom(number) {
      for (const held of [...headers.keys()]) if (held >= number) headers.delete(held);
      head = headers.size === 0 ? undefined : Math.max(...headers.keys());
    },
  };
}
