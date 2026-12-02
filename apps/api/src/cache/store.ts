import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, zstdCompress } from 'node:zlib';
import { LRUCache } from 'lru-cache';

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
  /** Maximum number of distinct keys building concurrently; excess misses reject with `InFlightLimitError`. */
  readonly maxInFlight?: number;
};

/** Raised when a cache miss would exceed `maxInFlight` concurrent distinct builds. */
export class InFlightLimitError extends Error {
  constructor() {
    super('Too many concurrent cache builds');
    this.name = 'InFlightLimitError';
  }
}

type Entry = {
  readonly identity: Buffer;
  readonly encoded: Map<Encoding, Promise<Buffer>>;
  /** The bytes this entry holds: its identity and every encoding built so far. */
  bytes: number;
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
 * An in-process LRU bounded by bytes (`lru-cache`, `maxSize` with each entry's own size). Each entry is built once per
 * key and version, and each encoding is compressed on first use and kept; the entry is stored again when an encoding
 * is added, which makes the cache count its new size. Eviction removes the least recently used entry first. An answer
 * over the bound is served but never kept (`maxEntrySize`), so it cannot push every other entry out. A change of the
 * bound in the settings starts a new, empty store.
 */
export function createResponseCache(limits: () => CacheLimits): ResponseCache {
  const flights = new Map<string, Promise<Entry>>();
  const store = (maxBytes: number) =>
    new LRUCache<string, Entry>({
      maxSize: maxBytes,
      maxEntrySize: maxBytes,
      sizeCalculation: (entry) => Math.max(1, entry.bytes),
    });
  let bound = limits().maxBytes;
  let lru = store(bound);
  /** The store for the current bound. */
  const current = (): LRUCache<string, Entry> => {
    const { maxBytes } = limits();
    if (maxBytes !== bound) {
      bound = maxBytes;
      lru = store(maxBytes);
    }
    return lru;
  };

  const load = (etag: string, build: () => Promise<Buffer>): Promise<Entry> => {
    const kept = current().get(etag);
    if (kept) return Promise.resolve(kept);
    let flight = flights.get(etag);
    if (!flight) {
      const { maxInFlight } = limits();
      if (maxInFlight !== undefined && flights.size >= maxInFlight) {
        return Promise.reject(new InFlightLimitError());
      }
      flight = build()
        .then((identity) => {
          const entry: Entry = { identity, encoded: new Map(), bytes: identity.length };
          current().set(etag, entry);
          return entry;
        })
        .finally(() => flights.delete(etag));
      flights.set(etag, flight);
    }
    return flight;
  };

  return {
    size: () => current().calculatedSize,
    body: async (etag, encoding, build) => {
      const hit = current().has(etag);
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
            entry.bytes += bytes.length;
            // Inserted again so the cache counts the bytes of the encoding; an entry already evicted, or replaced by a newer build of the same key, stays as it is.
            if (current().peek(etag) === entry) {
              // Removed and set again: `set` of the same object keeps its first size, a new insertion measures it afresh.
              current().delete(etag);
              current().set(etag, entry);
            }
          },
          () => entry.encoded.delete(encoding),
        );
      }
      return { bytes: await packed, encoding, hit };
    },
  };
}
