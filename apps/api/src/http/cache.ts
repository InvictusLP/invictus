import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ENCODINGS, type Encoding, InFlightLimitError, type ResponseCache } from '../cache/store.ts';
import { AppError } from './problem.ts';

/** An operation's cache policy: how long a public answer may be reused, and what its version hangs on. */
export type CachePolicy<Ctx, Input> = {
  readonly maxAgeSeconds: number;
  readonly staleWhileRevalidateSeconds: number;
  /** Changes when the source of the answer changes: a revision, a stamp, or a TTL epoch. */
  readonly version: (ctx: Ctx, input: Input) => string | Promise<string>;
};

const byCodeUnit = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** JSON with every object's keys sorted by code unit, so equal inputs have equal keys. */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(byCodeUnit))
      : v,
  ) ?? 'undefined';

export const etagOf = (operationId: string, input: unknown, version: string): string =>
  `"${createHash('sha256')
    .update(`${operationId}\0${canonical(input)}\0${version}`)
    .digest('base64url')
    .slice(0, 22)}"`;

/**
 * The best encoding the caller accepts, by quality and, among equals, by our preference; `q=0` refuses one, an
 * explicit entry beats `*`, and a caller that names none gets none. One pass over the header's entries.
 */
export function chooseEncoding(header: string | undefined): Encoding | undefined {
  if (!header) return undefined;
  const quality = new Map<string, number>();
  for (const entry of header.split(',')) {
    const [name = '', ...params] = entry.split(';').map((part) => part.trim().toLowerCase());
    const q = params.find((param) => param.startsWith('q='));
    const value = q === undefined ? 1 : Number(q.slice(2));
    // A malformed weight refuses the encoding: an uncompressed answer is always valid.
    if (name && !quality.has(name)) quality.set(name, Number.isFinite(value) ? value : 0);
  }
  let best: Encoding | undefined;
  let bestQuality = 0;
  for (const encoding of ENCODINGS) {
    const q = quality.get(encoding) ?? quality.get('*') ?? 0;
    if (q > bestQuality) [best, bestQuality] = [encoding, q];
  }
  return best;
}

/** Whether the caller already holds this entity: `If-None-Match` is `*` or a list of tags, weak ones compared as strong. */
const matches = (header: string | undefined, etag: string): boolean =>
  header !== undefined &&
  (header.trim() === '*' || header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag));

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
  const cacheControl = `public, max-age=${maxAgeSeconds}, stale-while-revalidate=${staleWhileRevalidateSeconds}`;
  if (matches(request.headers['if-none-match'], etag)) {
    request.cacheResult = '304';
    return reply
      .header('etag', etag)
      .header('cache-control', cacheControl)
      .header('vary', 'Accept-Encoding')
      .code(304)
      .send();
  }
  let result: Awaited<ReturnType<ResponseCache['body']>>;
  try {
    result = await cache.body(etag, chooseEncoding(request.headers['accept-encoding']), build);
  } catch (error) {
    if (error instanceof InFlightLimitError) {
      throw new AppError(503, 'unavailable', 'Too many concurrent requests', { retryAfterSeconds: 1 });
    }
    throw error;
  }
  const { bytes, encoding, hit } = result;
  request.cacheResult = hit ? 'hit' : 'miss';
  reply.header('etag', etag).header('cache-control', cacheControl).header('vary', 'Accept-Encoding');
  if (encoding) reply.header('content-encoding', encoding);
  return reply.type('application/json; charset=utf-8').send(bytes);
}
