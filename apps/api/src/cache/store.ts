import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, zstdCompress } from 'node:zlib';

export const ENCODINGS = ['zstd', 'br', 'gzip'] as const;
export type Encoding = (typeof ENCODINGS)[number];

const compressors: Record<Encoding, (body: Buffer) => Promise<Buffer>> = {
  zstd: (body) => promisify(zstdCompress)(body, { params: { [constants.ZSTD_c_compressionLevel]: 3 } }),
  br: (body) => promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }),
  gzip: (body) => promisify(gzip)(body),
};

export type CacheLimits = {
  /** The bytes the entries may hold, identity and encodings together. */
  readonly maxBytes: number;
  /** A body smaller than this is sent uncompressed. */
  readonly compressMinBytes: number;
};

type Entry = {
  readonly identity: Buffer;
  readonly encoded: Map<Encoding, Promise<Buffer>>;
  bytes: number;
  live: boolean;
};

/** A serialized answer: its bytes in the encoding the caller accepts. */
/** `hit`: the entry was already kept when asked, so nothing was built for this request. */
type Body = { readonly bytes: Buffer; readonly encoding: Encoding | undefined; readonly hit: boolean };

export type ResponseCache = {
  /** The answer for `etag`: from the store, else built once however many callers ask at the same time. */
  readonly body: (etag: string, encoding: Encoding | undefined, build: () => Promise<Buffer>) => Promise<Body>;
  readonly size: () => number;
};

/**
 * An in-process LRU bounded by bytes. Each entry is built once per key and version, and each encoding is compressed
 * on first use and kept. Eviction removes the least recently used entry first.
 */
export function createResponseCache(limits: () => CacheLimits): ResponseCache {
  const entries = new Map<string, Entry>();
  const flights = new Map<string, Promise<Entry>>();
  let total = 0;

  const evict = (): void => {
    const { maxBytes } = limits();
    for (const [key, entry] of entries) {
      if (total <= maxBytes) return;
      entries.delete(key);
      entry.live = false;
      total -= entry.bytes;
    }
  };

  const add = (entry: Entry, bytes: number): void => {
    entry.bytes += bytes;
    if (entry.live) total += bytes;
  };

  const load = (etag: string, build: () => Promise<Buffer>): Promise<Entry> => {
    const hit = entries.get(etag);
    if (hit) {
      entries.delete(etag);
      entries.set(etag, hit);
      evict();
      return Promise.resolve(hit);
    }
    let flight = flights.get(etag);
    if (!flight) {
      flight = build()
        .then((identity) => {
          // An answer over the bound is served but never kept, so it cannot push every other entry out.
          const entry: Entry = { identity, encoded: new Map(), bytes: 0, live: identity.length <= limits().maxBytes };
          if (!entry.live) return entry;
          entries.set(etag, entry);
          add(entry, identity.length);
          evict();
          return entry;
        })
        .finally(() => flights.delete(etag));
      flights.set(etag, flight);
    }
    return flight;
  };

  return {
    size: () => total,
    body: async (etag, encoding, build) => {
      const hit = entries.has(etag);
      const entry = await load(etag, build);
      if (!encoding || entry.identity.length < limits().compressMinBytes) {
        return { bytes: entry.identity, encoding: undefined, hit };
      }
      let packed = entry.encoded.get(encoding);
      if (!packed) {
        packed = compressors[encoding](entry.identity);
        entry.encoded.set(encoding, packed);
        packed.then(
          (bytes) => {
            add(entry, bytes.length);
            evict();
          },
          () => entry.encoded.delete(encoding),
        );
      }
      return { bytes: await packed, encoding, hit };
    },
  };
}
