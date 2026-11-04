import type { FastifyInstance, FastifyRequest } from 'fastify';

/** Whether a successful read is kept: decided from the trace id, so a kept trace keeps all its lines. */
const sampled = (traceId: string, oneIn: number): boolean => Number.parseInt(traceId.slice(0, 8), 16) % oneIn === 0;

/** Errors, throttled requests and every write are always kept; a successful read is kept one time in `oneIn`. */
const keep = (request: FastifyRequest, status: number, oneIn: number): boolean =>
  status >= 400 || request.method !== 'GET' || sampled(request.id, oneIn);

/**
 * One wide line per request, written when the response is sent. Probes and unknown paths have no operation and are not
 * logged unless they fail. The principal is not logged here; a caller is recorded by its kind.
 */
export function registerAccessLog(app: FastifyInstance, readSampleOneIn: () => number): void {
  app.addHook('onResponse', (request, reply, done) => {
    const status = reply.statusCode;
    const cfRay = request.headers['cf-ray'];
    if ((request.routeOptions.config.operationId || status >= 500) && keep(request, status, readSampleOneIn())) {
      request.log.info(
        {
          status,
          duration_ms: Math.round(reply.elapsedTime * 100) / 100,
          cache: request.cacheResult ?? undefined,
          bytes: Number(reply.getHeader('content-length')) || 0,
          caller_kind: request.caller?.kind,
          cf_ray: typeof cfRay === 'string' ? cfRay.slice(0, 64) : undefined,
        },
        'request',
      );
    }
    done();
  });
}
