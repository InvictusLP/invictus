import type { ProviderId } from '@invictus/contracts/internal';
import type { z } from 'zod';
import { type FetchOptions, GuardedFetchError, type guardedFetch } from '../http/guarded-fetch.ts';

/** What every adapter needs from outside: the guarded fetch and the clock, so a test fixes both. */
export type Deps = {
  fetch: typeof guardedFetch;
  /** Unix seconds. */
  now: () => number;
};

/** A value with where and when it was read, or why there is none; never zero for a missing figure. */
export type Reading<T> = { value: T; source: ProviderId; observedAt: number } | { unavailable: string };

/** An answer and what it cost, in the provider's own unit, for the budget guard. A call that was never made costs 0. */
export type Answered<T> = { reading: Reading<T>; cost: number };

const JSON_TYPES = ['application/json'] as const;
const MAX_BYTES = 1_048_576;

export type Fetched<T> = { body: T } | { unavailable: string; retryAfterS?: number };

/** A `JSON.parse` reviver that hands numbers on as the text the source wrote. */
const textOfNumbers = (_key: string, value: unknown, context?: { source?: string }): unknown =>
  typeof value === 'number' ? context?.source : value;

/** One GET or POST through the guarded fetch, the body parsed once by `schema`; any failure is a reason, not a throw. */
export const callJson = async <T>(
  deps: Deps,
  url: string,
  schema: z.ZodType<T>,
  options: Pick<FetchOptions, 'headers' | 'body' | 'method' | 'maxBytes'> & {
    /** The media types accepted, when a source serves its JSON under another (a raw file served as text). */
    contentTypes?: readonly string[];
    /** Numbers reach the schema as the text the source wrote (`"0.5"`), never as binary floats. */
    numbersAsText?: boolean;
  } = {},
): Promise<Fetched<T>> => {
  const { numbersAsText = false, contentTypes = JSON_TYPES, ...fetchOptions } = options;
  let result: Awaited<ReturnType<typeof guardedFetch>>;
  try {
    result = await deps.fetch(url, { contentTypes, maxBytes: MAX_BYTES, ...fetchOptions });
  } catch (error) {
    if (error instanceof GuardedFetchError) return { unavailable: `refused: ${error.code}` };
    throw error;
  }
  if (result.status === 429 || result.status === 503) {
    return {
      unavailable: 'rate limited',
      ...(result.retryAfterS === undefined ? {} : { retryAfterS: result.retryAfterS }),
    };
  }
  if (result.status < 200 || result.status > 299) return { unavailable: `status ${result.status}` };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(result.body), numbersAsText ? textOfNumbers : undefined);
  } catch {
    return { unavailable: 'answer is not JSON' };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? { body: parsed.data } : { unavailable: 'answer has an unexpected shape' };
};

/** A reason that says "ask again later", not "there is no answer": a limit, a refusal or a server error. */
export const isTransient = (reason: string): boolean => /^(rate limited|refused: |status 5)/.test(reason);
