import { type ContractOperation, operations } from '@invictus/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import { bind, type Erased } from '../../src/http/bind.ts';
import { registerContext, requestId } from '../../src/http/context.ts';
import { registerProblems } from '../../src/http/problem.ts';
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
  registerProblems(app);
  registerContext(app);
  return app;
}

/** Serves `id` with `run` as its handler. */
export function serve(app: FastifyInstance, id: string, run: Erased['run']): void {
  bind(app, operationOf(id), { run }, { services: fakeServices(), log: silentLog });
}
