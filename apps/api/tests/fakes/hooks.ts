import { type ContractOperation, operations } from '@invictus/contracts';
import { systemClock } from '@invictus/observability';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createResponseCache } from '../../src/cache/store.ts';
import { bind, type Erased } from '../../src/http/bind.ts';
import { registerContext, requestId } from '../../src/http/context.ts';
import { registerProblems } from '../../src/http/problem.ts';
import type { Attention } from '../../src/live/attention.ts';
import { defaultSettings } from '../../src/settings.ts';
import { fakeServices, silentLog } from './services.ts';

export const operationOf = (id: string): ContractOperation => {
  const operation = operations.find(({ operationId }) => operationId === id);
  if (!operation) throw new Error(`${id} is not in the registry`);
  return operation;
};

/** A server with the problem handler and request context, to which a test adds the hook it covers. */
export function bareServer(): FastifyInstance {
  const app = Fastify({ loggerInstance: silentLog, genReqId: (request) => requestId(request.headers) });
  app.decorateRequest('input', null);
  app.decorateRequest('idempotency', null as never);
  app.decorateRequest('cacheResult', null as never);
  registerProblems(app);
  registerContext(app);
  return app;
}

/**
 * Serves `id` with `run` as its handler. The tests of the hooks do not care what is answered, so the answer is left
 * unchecked unless `strict` asks for the registry schema.
 */
export function serve(
  app: FastifyInstance,
  id: string,
  run: Erased['run'],
  { cache, strict = false }: { cache?: Erased['cache']; strict?: boolean } = {},
): void {
  const store = createResponseCache(() => ({ maxBytes: 1_000_000, compressMinBytes: 64 }));
  const registered = operationOf(id);
  const operation: ContractOperation =
    strict || registered.response.status === 101
      ? registered
      : ({
          ...registered,
          response: { ...registered.response, schema: registered.response.schema && z.unknown() },
        } as ContractOperation);
  bind(
    app,
    operation,
    { run, ...(cache && { cache }) },
    {
      services: fakeServices(),
      log: silentLog,
      settings: () => defaultSettings,
      clock: systemClock,
      attention: {} as Attention,
      env: 'local',
    },
    store,
  );
}
