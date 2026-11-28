import type { DeliveryApi } from '../api/client.ts';
import { deliverPass } from './loop.ts';
import type { Sender } from './telegram.ts';

const PAGE = 20;
const SENT_MEMORY = 1000;

/**
 * Runs passes one after another, never two at once: the next starts `pollMs` after the last ended, or after the wait
 * Telegram asked for. A pass that throws (the api is down) is logged by `onError` with no detail of the answer and tried
 * again at the same pace. `stop` ends the wait and resolves once a pass in flight has finished.
 */
export function startDelivery(deps: {
  readonly api: DeliveryApi;
  readonly send: Sender;
  readonly pollMs: number;
  readonly onError: () => void;
  readonly onPass?: (result: { sent: number; dropped: number }) => void;
}): { stop: () => Promise<void> } {
  const sentIds = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  let stopped = false;
  const next = (ms: number) => {
    if (!stopped) timer = setTimeout(() => (running = pass()), ms);
  };
  const pass = async () => {
    let wait = deps.pollMs;
    try {
      const result = await deliverPass({
        api: deps.api,
        send: deps.send,
        sentIds,
        pageSize: PAGE,
        sentMemory: SENT_MEMORY,
      });
      deps.onPass?.(result);
      if (result.waitMs !== null) wait = Math.max(wait, result.waitMs);
    } catch {
      deps.onError();
    }
    next(wait);
  };
  running = pass();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
