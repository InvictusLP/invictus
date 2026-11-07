import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fresh from 'fresh';
import Negotiator from 'negotiator';
import { ENCODINGS, type Encoding, type ResponseCache } from '../cache/store.ts';

/** An operation's cache policy: how long a public answer may be reused, and what its version hangs on. */
export type CachePolicy<Ctx, Input> = {
  readonly maxAgeSeconds: number;
  readonly staleWhileRevalidateSeconds: number;
  /** Changes when the source of the answer changes: a revision, a stamp, or a TTL epoch. */
  readonly version: (ctx: Ctx, input: Input) => string | Promise<string>;
};

/** JSON with every object's keys sorted, so equal inputs have equal keys (RFC 8785, by `canonicalize`). */
export const canonical = (value: unknown): string => canonicalize(value) ?? 'undefined';

export const etagOf = (operationId: string, input: unknown, version: string): string =>
  `"${createHash('sha256')
    .update(`${operationId}\0${canonical(input)}\0${version}`)
    .digest('base64url')
    .slice(0, 22)}"`;

/**
 * The best encoding the caller accepts, by quality and, among equals, by our preference (`negotiator`); `q=0` refuses one, and a
 * caller that names none gets none.
 */
export function chooseEncoding(header: string | undefined): Encoding | undefined {
  if (!header) return undefined;
  // `negotiator` takes a tie-break order the published types omit.
  const negotiator = new Negotiator({ headers: { 'accept-encoding': header } }) as unknown as {
    encodings: (available: readonly string[], options: { preferred: readonly string[] }) => string[];
  };
  return negotiator.encodings(ENCODINGS, { preferred: ENCODINGS })[0] as Encoding | undefined;
}

/** Whether the caller already holds this entity: a matching `If-None-Match`, weak forms and `*` included (`fresh`). */
const matches = (header: string | undefined, etag: string): boolean =>
  header !== undefined && fresh({ 'if-none-match': header }, { etag });

export type Cacheable = {
  readonly operationId: string;
  readonly input: unknown;
  readonly version: string;
  readonly maxAgeSeconds: number;
  readonly staleWhileRevalidateSeconds: number;
  /** The serialized answer; runs once per key and version, however many callers ask. */
  readonly build: () => Promise<Buffer>;
};

/**
 * A public GET answered from the store: a matching `If-None-Match` is a 304 with no body built; otherwise the entry's
 * bytes in the encoding the caller accepts.
 */
export async function serveCached(
  cache: ResponseCache,
  request: FastifyRequest,
  reply: FastifyReply,
  { operationId, input, version, maxAgeSeconds, staleWhileRevalidateSeconds, build }: Cacheable,
): Promise<FastifyReply> {
  const etag = etagOf(operationId, input, version);
  reply
    .header('etag', etag)
    .header('cache-control', `public, max-age=${maxAgeSeconds}, stale-while-revalidate=${staleWhileRevalidateSeconds}`)
    .header('vary', 'Accept-Encoding');
  if (matches(request.headers['if-none-match'], etag)) {
    request.cacheResult = '304';
    return reply.code(304).send();
  }
  const { bytes, encoding, hit } = await cache.body(etag, chooseEncoding(request.headers['accept-encoding']), build);
  request.cacheResult = hit ? 'hit' : 'miss';
  if (encoding) reply.header('content-encoding', encoding);
  return reply.type('application/json; charset=utf-8').send(bytes);
}
