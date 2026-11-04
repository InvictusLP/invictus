import type { Handler } from '../define.ts';
import type { BatchContext } from './context.ts';
import type { IndexedEvent } from './decode.ts';

/** Where an event goes: the pool it is about and its handler, if the protocol uses the event. */
export type Route = Readonly<{ pool: string; handler: Handler<never> | undefined }>;

/**
 * Runs each event's handler in revision order. An event without a handler is one the protocol does not use. A handler
 * is synchronous: one that returns a promise would run past the batch, so it is a defect and stops the batch.
 */
export function dispatch(
  events: readonly IndexedEvent[],
  route: (event: IndexedEvent) => Route,
  batch: BatchContext,
): void {
  const ordered = [...events].sort((a, b) => (a.revision < b.revision ? -1 : a.revision > b.revision ? 1 : 0));
  for (const event of ordered) {
    const { pool, handler } = route(event);
    if (handler === undefined) continue;
    batch.enter(event, pool);
    const returned: unknown = (handler as Handler<unknown>)({
      event: { args: event.args, pool, timeMs: event.timeMs },
      context: batch.context,
    });
    if (returned !== undefined) throw new TypeError(`handler ${event.key} must be synchronous and return nothing`);
  }
}
