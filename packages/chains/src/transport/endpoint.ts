import type { Clock } from '@invictus/observability';
import { z } from 'zod';
import { ChainError, type ErrorKind } from '../errors.ts';
import { createBreaker } from './breaker.ts';
import type { TransportSettings } from './settings.ts';
import { type MethodClass, methodClasses, type Tier, tiers } from './tiers.ts';

/** Configuration of one endpoint. The URL is a secret: it is read only by the fetch call. */
export const endpointConfigSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,32}$/),
    tier: z.enum(tiers),
    url: z.url({ protocol: /^https?$/ }).max(2048),
    /** The method classes its probe passed; all when absent. */
    classes: z.array(z.enum(methodClasses)).min(1).optional(),
  })
  .strict();
export type EndpointConfig = z.infer<typeof endpointConfigSchema>;

/** The part of `fetch` the transport uses, so a test supplies its own. */
export type Fetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{
  status: number;
  headers: { get: (name: string) => string | null };
  body: ReadableStream<Uint8Array> | null;
}>;

export type Log = { readonly warn: (fields: Record<string, unknown>, message: string) => void };

export type EndpointStats = {
  calls: number;
  faults: number;
  rateLimited: number;
  invalid: number;
  disabled: number;
};

export type Endpoint = {
  readonly id: string;
  readonly tier: Tier;
  readonly serves: (methodClass: MethodClass) => boolean;
  /** One JSON-RPC call; returns `result`. Throws `ChainError`, which never carries the URL or provider text. */
  readonly call: (
    methodClass: MethodClass,
    method: string,
    params: readonly unknown[],
    validate?: (result: unknown) => void,
  ) => Promise<unknown>;
  readonly stats: () => Readonly<EndpointStats>;
};

export type EndpointDeps = {
  readonly chain: string;
  readonly clock: Clock;
  readonly fetch: Fetch;
  readonly log: Log;
  readonly settings: TransportSettings;
};

const envelope = z.object({
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

// Wording that means the key, the plan or the payment is at fault, not the request.
const FATAL =
  /unauthori[sz]ed|forbidden|invalid (api )?key|api key|quota|credits|payment required|out of (cu|compute)|max usage|usage limit/i;
const MAX_RETRY_AFTER_MS = 5 * 60_000;

function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined;
}

// What is the caller's doing and fails the same on every endpoint: a revert, bad parameters, a malformed request.
// A call that reverts or burns its gas does so on any endpoint.
const REQUEST_WORDS = /revert|out of gas|gas required exceeds/i;
const REQUEST_CODES = new Set([3, -32600, -32602, -32700]);

/** The body as text, read in chunks; null as soon as it passes `max` bytes, so a huge answer is never held whole. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (body === null) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function classifyRpcError(code: number, message: string): ErrorKind {
  // A revert reason is the contract's text: it must never match the wording below.
  if (REQUEST_CODES.has(code) || REQUEST_WORDS.test(message)) return 'request';
  if (FATAL.test(message)) return 'fatal';
  if (code === -32601 || code === -32004) return 'capability';
  // Anything else (-32000 "header not found", a pruned node, a limit) may be answered by another endpoint.
  return 'provider';
}

export function createEndpoint(config: EndpointConfig, deps: EndpointDeps): Endpoint {
  const { chain, clock, fetch, log, settings } = deps;
  const { id, tier } = config;
  const breakers = new Map<MethodClass, ReturnType<typeof createBreaker>>();
  const breakerOf = (methodClass: MethodClass) => {
    let breaker = breakers.get(methodClass);
    if (!breaker) {
      breaker = createBreaker(settings, clock);
      breakers.set(methodClass, breaker);
    }
    return breaker;
  };
  let disabledUntil = 0;
  const stats: EndpointStats = { calls: 0, faults: 0, rateLimited: 0, invalid: 0, disabled: 0 };

  // Every failure goes through here so the breaker, the counters and the log agree. Only ids and kinds are logged.
  function fail(methodClass: MethodClass, kind: ErrorKind, what: string, retryAfterMs?: number): never {
    const breaker = breakerOf(methodClass);
    if (kind === 'provider') {
      stats.faults += 1;
      if (breaker.failure()) log.warn({ chain, endpoint: id, methodClass }, 'breaker opened');
    } else if (kind === 'rate') {
      stats.rateLimited += 1;
      breaker.shed(retryAfterMs ?? settings.openMs);
    } else if (kind === 'fatal') {
      stats.disabled += 1;
      disabledUntil = clock.now() + settings.disableMs;
      breaker.shed(settings.disableMs); // Also ends a half-open trial, so a later one can be admitted.
      log.warn({ chain, endpoint: id, what }, 'endpoint disabled');
    } else if (kind === 'capability') {
      breaker.shed(settings.disableMs);
    } else {
      breaker.success(); // The endpoint answered; the request is what failed.
    }
    throw new ChainError(
      kind,
      `${id}: ${what}`,
      retryAfterMs === undefined ? { endpoint: id } : { endpoint: id, retryAfterMs },
    );
  }

  return {
    id,
    tier,
    serves: (methodClass) => config.classes === undefined || config.classes.includes(methodClass),
    async call(methodClass, method, params, validate) {
      if (clock.now() < disabledUntil || !breakerOf(methodClass).allow())
        throw new ChainError('open', `${id}: open`, { endpoint: id });
      stats.calls += 1;
      let response: Awaited<ReturnType<Fetch>>;
      try {
        response = await fetch(config.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 0, method, params }),
          signal: AbortSignal.timeout(settings.timeoutMs),
        });
      } catch {
        // The transport's own error would name the URL: keep nothing of it.
        return fail(methodClass, 'provider', 'network error or timeout');
      }
      const { status } = response;
      if (status < 200 || status >= 300) void response.body?.cancel().catch(() => {});
      if (status === 429) {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'), clock.now());
        return fail(methodClass, 'rate', 'http 429', retryAfter);
      }
      if (status === 401 || status === 402 || status === 403) return fail(methodClass, 'fatal', `http ${status}`);
      if (status === 413) return fail(methodClass, 'request', 'http 413');
      if (status >= 500 || status === 408) return fail(methodClass, 'provider', `http ${status}`);
      if (status < 200 || status >= 300) return fail(methodClass, 'provider', `http ${status}`);
      let text: string | null;
      try {
        text = await readCapped(response.body, settings.maxResponseBytes);
      } catch {
        return fail(methodClass, 'provider', 'network error or timeout');
      }
      // A state call too big for the cap is the request's doing (too many members): the caller can split it.
      if (text === null)
        return fail(methodClass, methodClass === 'state' ? 'request' : 'provider', 'answer over the size cap');
      let body: z.infer<typeof envelope>;
      try {
        body = envelope.parse(JSON.parse(text));
      } catch {
        return fail(methodClass, 'provider', 'malformed answer');
      }
      if (body.error) {
        const kind = classifyRpcError(body.error.code, body.error.message);
        return fail(methodClass, kind, `rpc error ${body.error.code}`);
      }
      if (!('result' in body)) return fail(methodClass, 'provider', 'malformed answer');
      try {
        validate?.(body.result);
      } catch (error) {
        // A refused answer counts against the endpoint and must not reset its fault count.
        stats.invalid += 1;
        if (breakerOf(methodClass).failure()) log.warn({ chain, endpoint: id, methodClass }, 'breaker opened');
        log.warn({ chain, endpoint: id, methodClass }, 'answer refused');
        throw error instanceof ChainError
          ? error
          : new ChainError('invalid', `${id}: answer rejected`, { endpoint: id });
      }
      breakerOf(methodClass).success();
      return body.result;
    },
    stats: () => ({ ...stats }),
  };
}
