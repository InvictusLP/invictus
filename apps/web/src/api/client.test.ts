import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { get, patch, remove } from './client.ts';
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

  it('does not ask again for a route the API does not serve yet', async () => {
    answer(501, problem(501, { title: 'Not Implemented' }));
    const error = await failureOf();
    expect([error.kind, error.status, error.retryable]).toEqual(['server', 501, false]);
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

describe('writes', () => {
  it('sends a PATCH with its body and idempotency key, and checks the answer', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await expect(patch('/v1/thing', { name: 'x' }, shape, { idempotencyKey: 'key-1' })).resolves.toEqual({ ok: true });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('PATCH');
    expect(new Headers(init.headers).get('idempotency-key')).toBe('key-1');
    expect(init.body).toBe('{"name":"x"}');
  });

  it('takes a 204 as a removal done', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(remove('/v1/thing')).resolves.toBeUndefined();
  });

  it('throws the problem of a removal that was refused', async () => {
    answer(409, problem(409, { detail: 'The wallet is busy.' }));
    await expect(remove('/v1/thing')).rejects.toMatchObject({ kind: 'rejected', reason: 'The wallet is busy.' });
  });

  it('never takes a removal answered with something else for done', async () => {
    answer(200, { ok: true });
    await expect(remove('/v1/thing')).rejects.toMatchObject({ kind: 'invalid-answer' });
  });
});
