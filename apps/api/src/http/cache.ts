import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ENCODINGS, type Encoding, type ResponseCache } from '../cache/store.ts';

/** An operation's cache policy: how long a public answer may be reused, and what its version hangs on. */
export type CachePolicy<Ctx, Input> = {
  readonly maxAgeSeconds: number;
  readonly staleWhileRevalidateSeconds: number;
  /** Changes when the source of the answer changes: a revision, a stamp, or a TTL epoch. */
  readonly version: (ctx: Ctx, input: Input) => string | Promise<string>;
};

/** JSON with every object's keys sorted, so equal inputs have equal keys. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export const etagOf = (operationId: string, input: unknown, version: string): string =>
  `"${createHash('sha256')
    .update(`${operationId}\0${canonical(input)}\0${version}`)
    .digest('base64url')
    .slice(0, 22)}"`;

/** The best encoding the caller accepts, by our preference; `q=0` refuses one. */
export function chooseEncoding(header: string | undefined): Encoding | undefined {
  if (!header) return undefined;
  const accepted = new Set<string>();
  for (const part of header.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (name && !(q && Number(q.slice(2)) === 0)) accepted.add(name);
  }
  return ENCODINGS.find((encoding) => accepted.has(encoding));
}

const matches = (header: string | undefined, etag: string): boolean =>
  header !== undefined &&
  header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag || tag.trim() === '*');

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
