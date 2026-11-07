import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, type Dispatcher, errors } from 'undici';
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

/**
 * The name lookup of every connection: the one place a host name becomes an address, so the address that is checked is
 * the address that is dialled (no second lookup an attacker's DNS could answer differently). One blocked address among
 * the answers refuses the host.
 */
export const guardedLookup =
  (resolve: NonNullable<FetchOptions['resolve']>, isBlocked: (address: string) => boolean): LookupFunction =>
  (hostname, options, callback) => {
    const origin = `https://${hostname}`;
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0) return callback(new GuardedFetchError('dns', origin), '', 0);
        if (addresses.some(isBlocked)) return callback(new GuardedFetchError('blocked-address', origin), '', 0);
        const answers = addresses.map((address) => ({ address, family: isIP(address) }));
        if (options.all) return callback(null, answers);
        const [first] = answers;
        return callback(null, first?.address ?? '', first?.family ?? 0);
      },
      () => callback(new GuardedFetchError('dns', origin), '', 0),
    );
  };

/** The client of one guarded fetch: its connections are made only to addresses `guardedLookup` passed. */
export const guardedAgent = (
  resolve: NonNullable<FetchOptions['resolve']>,
  limits: { timeoutMs: number; maxBytes: number },
  isBlocked: (address: string) => boolean = isBlockedAddress,
): Agent =>
  new Agent({
    connect: { lookup: guardedLookup(resolve, isBlocked), timeout: limits.timeoutMs },
    headersTimeout: limits.timeoutMs,
    bodyTimeout: limits.timeoutMs,
    maxResponseSize: limits.maxBytes,
  });

const TIMEOUTS = new Set(['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** What a failed send or read means: a refusal the lookup raised, a size cut, a deadline, or the network. */
const failure = (error: unknown, signal: AbortSignal, origin: string): GuardedFetchError => {
  for (let e = error; e instanceof Error; e = e.cause) {
    if (e instanceof GuardedFetchError) return e;
    if (e instanceof errors.ResponseExceededMaxSizeError) return new GuardedFetchError('too-large', origin);
    if (signal.aborted || TIMEOUTS.has((e as { code?: string }).code ?? '')) {
      return new GuardedFetchError('timeout', origin);
    }
  }
  return new GuardedFetchError('network', origin);
};

/** Stops reading a body that is not wanted; the abort the client raises for it has no one to tell. */
const discard = (body: Dispatcher.ResponseData['body']): void => {
  body.on('error', () => undefined).destroy();
};

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

const retryAfterSeconds = (value: string | undefined): number | undefined => {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value);
};

/**
 * The only way INVICTUS reads a URL it does not control: `https` on port 443, a host name (never an IP), every resolved
 * address outside the blocked ranges, the connection made to the address that was checked, each redirect checked
 * again, with limits on redirects, time, size and media type.
 */
export const guardedFetch = async (input: string, options: FetchOptions): Promise<FetchResult> => {
  const { maxBytes = 5 * 2 ** 20, timeoutMs = 10_000, resolve = resolveAll } = options;
  const dispatcher = guardedAgent(resolve, { timeoutMs, maxBytes });
  try {
    return await guardedFetchWithDispatcher(input, options, dispatcher);
  } finally {
    await dispatcher.destroy();
  }
};

/** Internal transport seam for tests; deliberately absent from the package exports. */
export const guardedFetchWithDispatcher = async (
  input: string,
  options: FetchOptions,
  dispatcher: Dispatcher,
): Promise<FetchResult> => {
  const { contentTypes, timeoutMs = 10_000, maxRedirects = 3 } = options;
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

    let response: Dispatcher.ResponseData;
    try {
      // Redirects are never followed by the client: each `Location` comes back here to be checked.
      response = await dispatcher.request({
        origin: url.origin,
        path: `${url.pathname}${url.search}`,
        method,
        headers: { ...headers, 'accept-encoding': 'identity' },
        body: body ?? null,
        signal,
      });
    } catch (error) {
      throw failure(error, signal, url.origin);
    }

    const status = response.statusCode;
    if (REDIRECTS.has(status)) {
      discard(response.body);
      const location = first(response.headers.location);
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

    const retryAfterS = retryAfterSeconds(first(response.headers['retry-after']));
    if (status < 200 || status >= 300) {
      discard(response.body);
      return { status, retryAfterS, body: new Uint8Array() };
    }
    const type = (first(response.headers['content-type']) ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!contentTypes.includes(type)) {
      discard(response.body);
      return fail('content-type');
    }
    try {
      return {
        status,
        retryAfterS,
        body: await response.body.bytes(),
        lastModified: first(response.headers['last-modified']),
      };
    } catch (error) {
      throw failure(error, signal, url.origin);
    }
  }
};
