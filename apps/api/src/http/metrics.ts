import type { Histogram } from '@opentelemetry/api';
import type { FastifyInstance } from 'fastify';

const OUTCOME = { hit: 'hit', miss: 'miss', '304': 'revalidated' } as const;

/**
 * Records how long each request of an operation took, in the one histogram of the process, with the operation's id and
 * the cache outcome (served from the cache `hit`, built `miss`, answered 304 `revalidated`, or `none` for an answer
 * that is not cacheable) as its only attributes: never the raw path, a query, a principal or a status, so the series count is
 * the number of operations times four. A request with no operation (a probe, an unknown path) is not recorded.
 */
export function registerOperationMetrics(app: FastifyInstance, duration: Histogram): void {
  app.addHook('onResponse', (request, reply, done) => {
    const operation = request.routeOptions.config.operationId;
    if (operation)
      duration.record(reply.elapsedTime, {
        operation,
        cache: (request.cacheResult ? OUTCOME[request.cacheResult] : undefined) ?? 'none',
      });
    done();
  });
}
