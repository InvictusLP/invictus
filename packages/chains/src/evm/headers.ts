/** `timestamp` is the header's own time in seconds. */
export type Header = {
  readonly number: number;
  readonly hash: string;
  readonly logsBloom: string;
  readonly timestamp: number;
};

/** The last `size` headers by number: what a log answer is checked against without another call. */
export type HeaderRing = {
  readonly add: (header: Header) => void;
  readonly get: (number: number) => Header | undefined;
  /** The highest block number seen, or undefined before the first header. */
  readonly head: () => number | undefined;
};

export function createHeaderRing(size = 256): HeaderRing {
  const headers = new Map<number, Header>();
  let head: number | undefined;
  return {
    add(header) {
      headers.set(header.number, header);
      if (head === undefined || header.number > head) head = header.number;
      while (headers.size > size) {
        const oldest = Math.min(...headers.keys());
        headers.delete(oldest);
      }
    },
    get: (number) => headers.get(number),
    head: () => head,
  };
}
