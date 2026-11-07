import { lookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { type RequestOptions, request } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from './ip-ranges.ts';

export type GuardedFetchCode =
  | 'scheme'
  | 'host'
  | 'port'
  | 'dns'
  | 'blocked-address'
  | 'redirect'
  | 'timeout'
  | 'too-large'
  | 'content-type'
  | 'network';

/** Carries the origin only: a path or query may hold a key, so neither reaches a message. */
export class GuardedFetchError extends Error {
  readonly code: GuardedFetchCode;

  constructor(code: GuardedFetchCode, origin: string) {
    super(`guarded fetch refused (${code}) at ${origin}`);
    this.code = code;
    this.name = 'GuardedFetchError';
  }
}

export type FetchOptions = {
  /** Lower-case media types accepted for a 2xx answer; anything else is refused. */
  contentTypes: readonly string[];
  maxBytes?: number;
  /** One deadline for the whole request, redirects included. */
  timeoutMs?: number;
  maxRedirects?: number;
  method?: 'GET' | 'POST';
  headers?: Readonly<Record<string, string>>;
  body?: string;
  /** All addresses of a host. Replaced in tests only. */
  resolve?: (host: string) => Promise<readonly string[]>;
  /** Opens the connection. Replaced in tests only. */
  transport?: (options: RequestOptions) => ClientRequest;
};

export type FetchResult = {
  /** Origin metadata for consumers that require matching publication times. */
  lastModified?: string | undefined;
  status: number;
  /** Seconds a 429 or 503 asked to wait, when it said so. */
  retryAfterS: number | undefined;
  /** The body of a 2xx answer; empty otherwise. */
  body: Uint8Array;
};

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DEFAULT_PORT = '443';

const resolveAll = async (host: string): Promise<readonly string[]> =>
  (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address);

/** One connection to the checked address; the host name stays in `Host` and the TLS name, so the certificate holds. */
const send = (
  url: URL,
  address: string,
  method: string,
  headers: Readonly<Record<string, string>>,
  body: string | undefined,
  transport: NonNullable<FetchOptions['transport']>,
  signal: AbortSignal,
): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    const req = transport({
      host: address,
      servername: url.hostname,
      port: 443,
      path: `${url.pathname}${url.search}`,
      method,
      headers: { ...headers, host: url.host, 'accept-encoding': 'identity' },
      signal,
    });
    req.once('response', resolve);
    req.once('error', reject);
    req.end(body);
  });

/** Reads a body up to `maxBytes`, then stops the stream. A stream that ends early rejects. */
const readBody = (response: IncomingMessage, maxBytes: number): Promise<Uint8Array | 'too-large'> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        response.destroy();
        resolve('too-large');
      } else {
        chunks.push(chunk);
      }
    });
    response.once('end', () => {
      done = true;
      resolve(Buffer.concat(chunks));
    });
    response.once('error', reject);
    response.once('close', () => {
      if (!done) reject(new Error('closed before the end'));
    });
  });

const retryAfterSeconds = (value: string | undefined): number | undefined => {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value);
};

/**
 * The only way INVICTUS reads a URL it does not control: `https` on port 443, a host name (never an IP), every resolved
 * address outside the blocked ranges, the connection pinned to the checked address, each redirect checked again, with
 * limits on redirects, time, size and media type.
 */
export const guardedFetch = async (input: string, options: FetchOptions): Promise<FetchResult> => {
  const {
    contentTypes,
    maxBytes = 5 * 2 ** 20,
    timeoutMs = 10_000,
    maxRedirects = 3,
    resolve = resolveAll,
    transport = request,
  } = options;
  const signal = AbortSignal.timeout(timeoutMs);
  let method = options.method ?? 'GET';
  let headers = options.headers ?? {};
  let body = options.body;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new GuardedFetchError('scheme', 'invalid url');
  }

  for (let hop = 0; ; hop++) {
    const fail = (code: GuardedFetchCode): never => {
      throw new GuardedFetchError(code, url.origin);
    };
    if (url.protocol !== 'https:') fail('scheme');
    if (url.username || url.password || isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) fail('host');
    if ((url.port || DEFAULT_PORT) !== DEFAULT_PORT) fail('port');

    const addresses = await Promise.race([
      resolve(url.hostname).catch(() => fail('dns')),
      new Promise<never>((_, reject) => {
        const expire = () => reject(new GuardedFetchError('timeout', url.origin));
        if (signal.aborted) expire();
        else signal.addEventListener('abort', expire, { once: true });
      }),
    ]);
    const [address] = addresses;
    if (address === undefined) fail('dns');
    if (addresses.some(isBlockedAddress)) fail('blocked-address');

    let response: IncomingMessage;
    try {
      response = await send(url, address as string, method, headers, body, transport, signal);
    } catch {
      return fail(signal.aborted ? 'timeout' : 'network');
    }

    const status = response.statusCode ?? 0;
    if (REDIRECTS.has(status)) {
      response.resume();
      const location = response.headers.location;
      if (hop >= maxRedirects || location === undefined) fail('redirect');
      let next: URL;
      try {
        next = new URL(location as string, url);
      } catch {
        return fail('redirect');
      }
      if (next.origin !== url.origin) headers = { accept: headers.accept ?? '*/*' };
      if (status === 303 || next.origin !== url.origin) {
        method = 'GET';
        body = undefined;
      }
      url = next;
      continue;
    }

    const retryAfterS = retryAfterSeconds(response.headers['retry-after']);
    if (status < 200 || status >= 300) {
      response.resume();
      return { status, retryAfterS, body: new Uint8Array() };
    }
    const type = (response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!contentTypes.includes(type)) {
      response.destroy();
      return fail('content-type');
    }
    if (Number(response.headers['content-length']) > maxBytes) {
      response.destroy();
      return fail('too-large');
    }
    let read: Uint8Array | 'too-large';
    try {
      read = await readBody(response, maxBytes);
    } catch {
      return fail(signal.aborted ? 'timeout' : 'network');
    }
    if (read === 'too-large') return fail('too-large');
    return { status, retryAfterS, body: read, lastModified: response.headers['last-modified'] };
  }
};
