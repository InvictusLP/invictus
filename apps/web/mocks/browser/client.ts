import type { LiveTransportFactory } from '@/api/live-transport.ts';
import type { MockResponse } from '../handlers/pools.ts';
import { MOCK_WORKER_URL } from './asset.ts';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

let worker: Worker | undefined;
let serial = 0;
const pending = new Map<number, { resolve: (response: MockResponse) => void; reject: (cause: Error) => void }>();
const streams = new Map<number, Parameters<LiveTransportFactory>[0]>();
function channel() {
  if (worker) return worker;
  worker = new Worker(MOCK_WORKER_URL, { type: 'module', name: 'invictus-preview' });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const message = event.data;
    if (message.type === 'response' || message.type === 'failure') {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.type === 'response') request?.resolve(message.response);
      else request?.reject(new Error(message.message));
    } else if (message.type === 'live-closed') {
      streams.get(message.id)?.onClose();
      streams.delete(message.id);
    } else if (message.message.type === 'hello') streams.get(message.id)?.onOpen();
    else streams.get(message.id)?.onMessage(message.message);
  };
  worker.onerror = () => {
    for (const request of pending.values()) request.reject(new Error('Mock worker unavailable'));
    pending.clear();
    for (const stream of streams.values()) stream.onClose();
    streams.clear();
    worker?.terminate();
    worker = undefined;
  };
  try {
    worker.postMessage({
      type: 'configure',
      configuration: JSON.parse(localStorage.getItem('invictus.mock-config') ?? '{"scenario":"healthy"}'),
    } satisfies WorkerRequest);
  } catch {
    /* Storage may be unavailable; healthy defaults still work. */
  }
  return worker;
}
export async function mockFetch(url: string, init: RequestInit): Promise<Response> {
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (pending.size >= 128) throw new Error('Too many pending preview requests');
  const id = ++serial;
  const bus = channel();
  const result = await new Promise<MockResponse>((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Mock request timed out'));
    }, 15_000);
    const cancel = () => {
      pending.delete(id);
      clearTimeout(timeout);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    pending.set(id, {
      resolve: (response) => {
        clearTimeout(timeout);
        init.signal?.removeEventListener('abort', cancel);
        resolve(response);
      },
      reject: (cause) => {
        clearTimeout(timeout);
        init.signal?.removeEventListener('abort', cancel);
        reject(cause);
      },
    });
    init.signal?.addEventListener('abort', cancel, { once: true });
    const headers = new Headers(init.headers);
    bus.postMessage({
      type: 'request',
      id,
      url,
      init: {
        method: init.method ?? 'GET',
        ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) } : {}),
        ...(headers.has('idempotency-key') ? { idempotencyKey: headers.get('idempotency-key') ?? '' } : {}),
      },
    } satisfies WorkerRequest);
  });
  const response = new Response(null, {
    status: result.status,
    headers: { 'content-type': 'application/json', ...result.headers },
  });
  // Structured cloning already delivered JSON-compatible data. Keep validation in the API client,
  // without serializing and parsing the same response again on the UI thread.
  response.json = async () => result.body;
  return response;
}
export const mockLiveTransport: LiveTransportFactory = (handlers) => {
  const id = ++serial;
  const bus = channel();
  streams.set(id, handlers);
  bus.postMessage({ type: 'live-open', id } satisfies WorkerRequest);
  return {
    send: (message) => bus.postMessage({ type: 'live-send', id, message } satisfies WorkerRequest),
    close: () => {
      bus.postMessage({ type: 'live-close', id } satisfies WorkerRequest);
      streams.delete(id);
    },
  };
};
