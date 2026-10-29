import { problemSchema } from '@invictus/contracts';
import { ApiError } from './errors';

/** What the client needs of a zod shape: check a value, and say whether it passed. */
type Shape<T> = {
  safeParse: (value: unknown, context?: { jitless: boolean }) => { success: true; data: T } | { success: false };
};

type Params = Record<string, string | number | undefined | null>;

const withParams = (path: string, params: Params = {}) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params))
    if (value !== undefined && value !== null) search.set(name, String(value));
  const query = search.toString();
  return query ? `${path}?${query}` : path;
};

/** Reads an answer: the checked body, or the `ApiError` its status and body describe. */
async function answerOf<T>(response: Response, shape: Shape<T>) {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const declared = problemSchema.safeParse(body);
    const retryAfter = declared.success ? declared.data.retryAfterSeconds : undefined;
    const { status } = response;
    if (status === 429) throw new ApiError('rate-limited', { status, retryAfterSeconds: retryAfter });
    // The dev server answers 404 or 5xx itself when no API is behind it.
    if (status >= 500) throw new ApiError('server', { status });
    // An error that is not in the API's own shape did not come from the API: nothing is behind this address.
    if (!declared.success) throw new ApiError('network');
    throw new ApiError('rejected', { status, reason: (declared.data.detail ?? declared.data.title).slice(0, 200) });
  }

  // A cold preview visits many shapes once; avoid compiling validators on the UI thread.
  const parsed = shape.safeParse(body, { jitless: true });
  if (!parsed.success) throw new ApiError('invalid-answer', { status: response.status });
  return parsed.data;
}

/** The request itself; a failure to reach the API is `network`, and a cancel by the caller is passed on as it is. */
async function reach(url: string, init: RequestInit) {
  try {
    if (process.env.NEXT_PUBLIC_MOCK_MODE !== 'false') {
      const { mockFetch } = await import('../../mocks/browser/client.ts');
      return await mockFetch(url, init);
    }
    const origin = (process.env.NEXT_PUBLIC_API_ORIGIN ?? '').replace(/\/$/, '');
    return await fetch(origin + url, { ...init, credentials: 'include' });
  } catch (cause) {
    // A request the caller cancelled is not a failure of the API.
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiError('network');
  }
}

/**
 * Sends one GET request to the API and returns the answer in its checked shape, or throws an `ApiError`. The API is
 * on this origin (`/v1/...`), so no address of it is in the browser. An answer that does not match its shape is an
 * error: it is never shown partly.
 */
export async function get<T>(path: string, shape: Shape<T>, options: { params?: Params; signal?: AbortSignal } = {}) {
  const response = await reach(withParams(path, options.params), {
    headers: { accept: 'application/json' },
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return answerOf(response, shape);
}

/**
 * Sends one write of a JSON body, for a route that changes something (docs/web-api.md, Limits): it carries an
 * `Idempotency-Key`, so the same request sent twice, after a timeout or a double press, does the change once.
 */
async function write<T>(
  method: 'POST' | 'PATCH',
  path: string,
  body: unknown,
  shape: Shape<T>,
  options: { idempotencyKey: string },
) {
  const response = await reach(path, {
    method,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'idempotency-key': options.idempotencyKey,
    },
    body: JSON.stringify(body),
  });
  return answerOf(response, shape);
}

/** Creates or does something: `POST` of a JSON body, answered in `shape`. */
export const post = <T>(path: string, body: unknown, shape: Shape<T>, options: { idempotencyKey: string }) =>
  write('POST', path, body, shape, options);

/** Changes part of something: `PATCH` of a JSON body, answered in `shape`. */
export const patch = <T>(path: string, body: unknown, shape: Shape<T>, options: { idempotencyKey: string }) =>
  write('PATCH', path, body, shape, options);

/** Removes something: `DELETE`, answered with no body (204). A failure throws an `ApiError` as every other call. */
export async function remove(path: string) {
  const response = await reach(path, { method: 'DELETE', headers: { accept: 'application/json' } });
  if (response.status === 204) return;
  await answerOf(response, { safeParse: () => ({ success: false }) });
}

/** The wait before a list that is failing, but still has its last answer on screen, is read again. */
const FAILING_MS = 30_000;

/**
 * The wait before a polled list is read again (`refetchInterval`). Its pace while it answers; thirty seconds while it
 * fails with an answer still on screen; and not again by itself while it fails with nothing on screen, where its
 * error screen offers the retry. A query with no answer goes back to pending each time it is read again, so polling it
 * would turn its error screen back into a loading one every few seconds, and would ask a service that is down as
 * often as one that is up.
 */
export const pollEvery = (pace: number | false, state: { status: string; data: unknown }) => {
  if (pace === false || state.status !== 'error') return pace;
  return state.data === undefined ? false : FAILING_MS;
};
