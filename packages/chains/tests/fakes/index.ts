import type { Fetch } from '../../src/transport/endpoint.ts';

export type FakeAnswer = {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as JSON; a string is sent as it is. */
  readonly body?: unknown;
};

export type FakeCall = {
  readonly url: string;
  readonly method: string;
  readonly params: readonly unknown[];
  /** The `redirect` mode the transport asked `fetch` for. */
  readonly redirect: string;
};

/** A deterministic `fetch`: answers come from `answer`, keyed by the URL it was called with, and every call is kept. */
export function createFakeFetch(answer: (call: FakeCall) => FakeAnswer | Promise<FakeAnswer>): {
  readonly fetch: Fetch;
  readonly calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const fetch: Fetch = async (url, init) => {
    const request = JSON.parse(init.body) as { method: string; params: readonly unknown[] };
    const call = { url, method: request.method, params: request.params, redirect: init.redirect };
    calls.push(call);
    const { status = 200, headers = {}, body } = await answer(call);
    const text = typeof body === 'string' ? body : JSON.stringify(body ?? {});
    return {
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      body: new Response(text).body,
    };
  };
  return { fetch, calls };
}

export const result = (value: unknown): FakeAnswer => ({ body: { jsonrpc: '2.0', id: 0, result: value } });
export const rpcError = (code: number, message: string): FakeAnswer => ({
  body: { jsonrpc: '2.0', id: 0, error: { code, message } },
});

/** A clock a test moves by hand. */
export function createManualClock(start = 1_000_000): {
  readonly now: () => number;
  readonly advance: (ms: number) => void;
} {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}
