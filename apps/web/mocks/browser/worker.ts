/// <reference lib="webworker" />

import { createLiveHub } from '../handlers/live-hub.ts';
import { createMockRuntime } from '../runtime.ts';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

const worker = self as unknown as DedicatedWorkerGlobalScope;
function createContext(configuration?: Parameters<typeof createMockRuntime>[0]) {
  const runtime = createMockRuntime(configuration);
  return { runtime, hub: createLiveHub(runtime.market, () => runtime.scenario, runtime.epoch) };
}
let context: ReturnType<typeof createContext> | undefined;
const connections = new Map<number, string>();
let ticking: ReturnType<typeof setInterval> | undefined;
const emit = (message: WorkerResponse) => worker.postMessage(message);
worker.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (message.type === 'configure') {
    if (connections.size > 0) return;
    context = createContext(message.configuration);
    return;
  }
  context ??= createContext();
  const { runtime, hub } = context;
  if (message.type === 'request') {
    try {
      const response = runtime.request(message.url, message.init);
      if (response.delayMs) setTimeout(() => emit({ type: 'response', id: message.id, response }), response.delayMs);
      else emit({ type: 'response', id: message.id, response });
    } catch {
      emit({ type: 'failure', id: message.id, message: 'The mock could not produce a valid contract response.' });
    }
  } else if (message.type === 'live-open') {
    if (!hub.accepting()) {
      emit({ type: 'live-closed', id: message.id });
      return;
    }
    const connection = hub.open(
      (data) => emit({ type: 'live-message', id: message.id, message: data }),
      () => emit({ type: 'live-closed', id: message.id }),
    );
    connections.set(message.id, connection);
    ticking ??= setInterval(() => hub.tick(Math.floor(runtime.now())), 1000);
  } else if (message.type === 'live-send') {
    const connection = connections.get(message.id);
    if (connection) hub.receive(connection, message.message, Math.floor(runtime.now()));
  } else {
    const connection = connections.get(message.id);
    if (connection) hub.close(connection);
    connections.delete(message.id);
    if (connections.size === 0) {
      clearInterval(ticking);
      ticking = undefined;
    }
  }
};
