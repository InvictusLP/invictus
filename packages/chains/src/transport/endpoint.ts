import type { Clock } from '@invictus/observability';
import {
  BrokenCircuitError,
  type CircuitBreakerPolicy,
  ConsecutiveBreaker,
  circuitBreaker,
  handleType,
} from 'cockatiel';
import { z } from 'zod';
import { ChainError, type ErrorKind } from '../errors.ts';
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
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
    /** A node answers in place: a redirect would send the request, and the secret URL's key, somewhere else. */
    redirect: 'error';
  },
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
    isNullError?: (code: number, message: string) => boolean,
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

/**
 * A fault of the endpoint itself: the one kind the breaker counts. It carries the error the caller gets, so a refused
 * answer and a node-side error pass through the breaker and come out unchanged.
 */
class EndpointFault extends Error {
  readonly error: ChainError;
  constructor(error: ChainError) {
    super(error.message);
    this.error = error;
  }
}

/** The caller's own mistake, which the endpoint answered: the breaker sees a success. */
class Refusal extends Error {
  readonly error: ChainError;
  constructor(error: ChainError) {
    super(error.message);
    this.error = error;
  }
}

/** What an attempt gives back without being a fault of the endpoint: the answer, or the caller's own mistake. */
type Attempt = { readonly result: unknown } | { readonly refused: ChainError };

export function createEndpoint(config: EndpointConfig, deps: EndpointDeps): Endpoint {
  const { chain, clock, fetch, log, settings } = deps;
  const { id, tier } = config;
  // One breaker per method class: consecutive faults open it, and after `openMs` one trial call decides.
  const breakers = new Map<MethodClass, CircuitBreakerPolicy>();
  const breakerOf = (methodClass: MethodClass) => {
    let breaker = breakers.get(methodClass);
    if (!breaker) {
      breaker = circuitBreaker(handleType(EndpointFault), {
        halfOpenAfter: settings.openMs,
        breaker: new ConsecutiveBreaker(settings.failureThreshold),
      });
      breaker.onBreak(() => log.warn({ chain, endpoint: id, methodClass }, 'breaker opened'));
      breakers.set(methodClass, breaker);
    }
    return breaker;
  };
  // A rate limit or a missing method closes the class for a while without counting a fault; a fatal answer closes the
  // whole endpoint.
  const shedUntil = new Map<MethodClass, number>();
  let disabledUntil = 0;
  const stats: EndpointStats = { calls: 0, faults: 0, rateLimited: 0, invalid: 0, disabled: 0 };

  // Every failure goes through here so the breaker, the counters and the log agree. Only ids and kinds are logged.
  function fail(methodClass: MethodClass, kind: ErrorKind, what: string, retryAfterMs?: number): never {
    const error = new ChainError(
      kind,
      `${id}: ${what}`,
      retryAfterMs === undefined ? { endpoint: id } : { endpoint: id, retryAfterMs },
    );
    if (kind === 'provider') {
      stats.faults += 1;
      throw new EndpointFault(error);
    }
    if (kind === 'rate') {
      stats.rateLimited += 1;
      shedUntil.set(methodClass, clock.now() + (retryAfterMs ?? settings.openMs));
    } else if (kind === 'fatal') {
      stats.disabled += 1;
      disabledUntil = clock.now() + settings.disableMs;
      log.warn({ chain, endpoint: id, what }, 'endpoint disabled');
    } else if (kind === 'capability') {
      shedUntil.set(methodClass, clock.now() + settings.disableMs);
    }
    // A request fault is the caller's own mistake and the endpoint answered: handed back, the breaker sees a success.
    if (kind === 'request') throw new Refusal(error);
    throw error;
  }

  // One call to the endpoint, which throws what it is not: an `EndpointFault` for the breaker to count, a `Refusal` for
  // the caller's own mistake, or the `ChainError` that closes the endpoint or the class.
  async function run(
    methodClass: MethodClass,
    method: string,
    params: readonly unknown[],
    validate?: (result: unknown) => void,
    isNullError?: (code: number, message: string) => boolean,
  ): Promise<unknown> {
    stats.calls += 1;
    let response: Awaited<ReturnType<Fetch>>;
    try {
      response = await fetch(config.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 0, method, params }),
        signal: AbortSignal.timeout(settings.timeoutMs),
        redirect: 'error',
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
    if (body.error && isNullError?.(body.error.code, body.error.message)) {
      body = { result: null };
    }
    if (body.error) {
      // A minimum-context lag is specific to this read: try another node without faulting the logs breaker.
      if (method === 'getSignaturesForAddress' && body.error.code === -32016)
        return fail(methodClass, 'unavailable', 'minimum context slot not reached');
      const kind = classifyRpcError(body.error.code, body.error.message);
      return fail(methodClass, kind, `rpc error ${body.error.code}`);
    }
    if (!('result' in body)) return fail(methodClass, 'provider', 'malformed answer');
    try {
      validate?.(body.result);
    } catch (error) {
      // A refused answer counts against the endpoint and must not reset its fault count.
      stats.invalid += 1;
      log.warn({ chain, endpoint: id, methodClass }, 'answer refused');
      throw new EndpointFault(
        error instanceof ChainError ? error : new ChainError('invalid', `${id}: answer rejected`, { endpoint: id }),
      );
    }
    return body.result;
  }

  return {
    id,
    tier,
    serves: (methodClass) => config.classes === undefined || config.classes.includes(methodClass),
    async call(methodClass, method, params, validate, isNullError) {
      // Checked on entry and again when the attempt starts: a call that waited behind a half-open trial must not reach
      // the endpoint if that trial shut it (a fatal answer) or its class (a rate limit, a missing method).
      const shut = () => clock.now() < disabledUntil || clock.now() < (shedUntil.get(methodClass) ?? 0);
      const refuse = () => new ChainError('open', `${id}: open`, { endpoint: id });
      if (shut()) throw refuse();
      const attempt = async (): Promise<Attempt> => {
        if (shut()) throw refuse();
        try {
          return { result: await run(methodClass, method, params, validate, isNullError) };
        } catch (error) {
          if (error instanceof Refusal) return { refused: error.error };
          throw error;
        }
      };
      let outcome: Attempt;
      try {
        outcome = await breakerOf(methodClass).execute(attempt);
      } catch (error) {
        if (error instanceof BrokenCircuitError) throw new ChainError('open', `${id}: open`, { endpoint: id });
        throw error instanceof EndpointFault ? error.error : error;
      }
      if ('refused' in outcome) throw outcome.refused;
      return outcome.result;
    },
    stats: () => ({ ...stats }),
  };
}
