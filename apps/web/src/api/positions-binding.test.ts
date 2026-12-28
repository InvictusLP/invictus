import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, getBoundPositions, post, remove } from './client';
import { POSITIONS_BINDING_REQUEST } from './positions-binding';

const marker = 'a'.repeat(64);
const payload = { positions: [], asOf: 2 };
const shape = {
  safeParse: (value: unknown) => ({ success: true as const, data: value }),
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_MOCK_MODE', 'false');
  vi.stubEnv('NEXT_PUBLIC_API_ORIGIN', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('bound Positions transport', () => {
  it('uses the marker only for Positions and disables HTTP cache reuse', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json(payload));
    vi.stubGlobal('fetch', fetcher);
    await expect(getBoundPositions(shape, marker)).resolves.toEqual(payload);
    await get('/v1/me/settings', shape);
    const [path, init] = fetcher.mock.calls[0]!;
    expect(path).toBe('/v1/me/positions');
    expect(init.credentials).toBe('same-origin');
    expect(init.redirect).toBe('error');
    expect(init.mode).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(new Headers(init.headers).get(POSITIONS_BINDING_REQUEST)).toBe(marker);
    expect(new Headers(fetcher.mock.calls[1]![1].headers).has(POSITIONS_BINDING_REQUEST)).toBe(false);
  });

  it.each([null, '', 'A'.repeat(64), `${marker}, ${marker}`, `${marker}\n`])(
    'rejects a missing or malformed marker before fetch',
    async (bad) => {
      const fetcher = vi.fn();
      vi.stubGlobal('fetch', fetcher);
      await expect(getBoundPositions(shape, bad)).rejects.toMatchObject({ kind: 'rejected', status: 428 });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each([400, 401, 412, 428])('never retries an HTTP %i with an unbound request', async (status) => {
    const fetcher = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal('fetch', fetcher);
    await expect(getBoundPositions(shape, marker)).rejects.toMatchObject({ kind: 'rejected', status });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('discards a successful response after its associated query was cancelled', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        controller.abort();
        return Response.json(payload);
      }),
    );
    await expect(getBoundPositions(shape, marker, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it.each([undefined, 'true'])('ordinary reads never route to a mock regardless of the flag', async (mode) => {
    vi.stubEnv('NEXT_PUBLIC_MOCK_MODE', mode);
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json(payload));
    vi.stubGlobal('fetch', fetcher);
    await expect(get('/v1/network', shape)).resolves.toEqual(payload);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/v1/network');
  });

  it('rejects attempts to use the scoped transport for another route or method', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(
      post('/v1/me/settings', {}, shape, { idempotencyKey: 'test', boundSession: true }),
    ).rejects.toMatchObject({ kind: 'rejected', status: 400 });
    await expect(remove('/v1/me/positions', true)).rejects.toMatchObject({ kind: 'rejected', status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps guarded Positions on this origin while ordinary API calls keep their configured origin', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json(payload));
    vi.stubGlobal('fetch', fetcher);
    vi.stubEnv('NEXT_PUBLIC_API_ORIGIN', 'https://api.example.test');
    await expect(getBoundPositions(shape, marker)).resolves.toEqual(payload);
    await get('/v1/network', shape);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/v1/me/positions');
    expect(fetcher.mock.calls[1]?.[0]).toBe('https://api.example.test/v1/network');
  });
});
