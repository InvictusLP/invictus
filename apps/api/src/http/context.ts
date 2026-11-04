import { randomBytes } from 'node:crypto';
import { currentTraceparent, extractTrace, runWithContext } from '@invictus/observability';
import type { FastifyInstance } from 'fastify';

/**
 * The request id is the trace id: the active trace, else the caller's `traceparent`, else a new one. A request id
 * the caller sent is never trusted.
 */
export function requestId(headers: Readonly<Record<string, string | string[] | undefined>>): string {
  const traceparent = headers.traceparent;
  const carrier = { traceparent: typeof traceparent === 'string' ? traceparent : undefined };
  const header = currentTraceparent() ?? currentTraceparent(extractTrace(carrier));
  return header?.split('-')[1] ?? randomBytes(16).toString('hex');
}

/** Everything the request awaits runs with its operation id in the log context. */
export function registerContext(app: FastifyInstance): void {
  app.addHook('onRequest', (request, _reply, done) => {
    const op = request.routeOptions.config.operationId;
    runWithContext(op ? { op } : {}, done);
  });
}
