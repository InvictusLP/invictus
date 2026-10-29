import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { get } from './client.ts';
import { ApiError } from './errors.ts';

const shape = z.object({ ok: z.literal(true) });
const problem = (status: number, extra: Record<string, unknown> = {}) => ({
  type: 'about:blank',
  title: 'Problem',
  status,
  code: 'some_code',
  ...extra,
});

/** Answers every fetch with this status and JSON body. */
const answer = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );

const failureOf = async () => {
  try {
    await get('/v1/thing', shape);
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the request to fail');
};

beforeEach(() => vi.stubEnv('NEXT_PUBLIC_MOCK_MODE', 'false'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('get', () => {
  it('returns an answer of the agreed shape', async () => {
    answer(200, { ok: true });
    await expect(get('/v1/thing', shape)).resolves.toEqual({ ok: true });
  });

  it('rejects an answer of another shape as invalid, never showing part of it', async () => {
    answer(200, { ok: 'yes' });
    expect((await failureOf()).kind).toBe('invalid-answer');
  });

  it('reads the wait of a rate limit from the problem', async () => {
    answer(429, problem(429, { retryAfterSeconds: 30 }));
    const error = await failureOf();
    expect([error.kind, error.retryAfterSeconds]).toEqual(['rate-limited', 30]);
  });

  it('carries the detail of a refusal the user can act on', async () => {
    answer(422, problem(422, { detail: 'The range is too wide.' }));
    const error = await failureOf();
    expect([error.kind, error.reason, error.retryable]).toEqual(['rejected', 'The range is too wide.', false]);
  });

  it('falls back to the title when a refusal has no detail', async () => {
    answer(404, problem(404, { title: 'Not Found' }));
    expect((await failureOf()).reason).toBe('Not Found');
  });

  it('treats an error that is not a problem as nothing answering at that address', async () => {
    answer(404, { message: 'not here' });
    expect((await failureOf()).kind).toBe('network');
  });

  it('treats a 5xx as a failure of the server, whatever its body', async () => {
    answer(503, problem(503));
    const error = await failureOf();
    expect([error.kind, error.retryable]).toEqual(['server', true]);
  });

  it('turns a failed fetch into a network error but passes a cancel on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    expect((await failureOf()).kind).toBe('network');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new DOMException('stop', 'AbortError'))),
    );
    await expect(get('/v1/thing', shape)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
