import type { ContractOperation } from '@invictus/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from './problem.ts';

/**
 * Checks the caller against the registry entry: an operation that needs a caller refuses an anonymous one with 401, and
 * a caller the entry does not list with 403 `web_only`. Runs after the gate, which sets `request.caller`.
 */
export function registerRequire(app: FastifyInstance, operations: ReadonlyMap<string, ContractOperation>): void {
  app.addHook('preHandler', async (request) => {
    const operation = operations.get(request.routeOptions.config.operationId ?? '');
    if (!operation || operation.auth === 'none') return;
    const { caller } = request;
    if (caller.kind === 'anon') throw new AppError(401, 'unauthenticated', 'Authentication required');
    if (!operation.callers.includes(caller.kind)) {
      throw new AppError(403, 'web_only', 'This is done on the web', { webPath: '/' });
    }
  });
}
