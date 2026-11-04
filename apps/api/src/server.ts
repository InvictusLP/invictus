import Fastify, { type FastifyBaseLogger, type FastifyInstance, LogController } from 'fastify';
import { bind } from './http/bind.ts';
import { type Lifecycle, registerHealth } from './http/health.ts';
import { type ListenerKind, routesFor } from './routes.ts';
import type { Services } from './services.ts';

export type ServerOptions = {
  readonly kind: ListenerKind;
  readonly services: Services;
  readonly log: FastifyBaseLogger;
  readonly lifecycle: Lifecycle;
};

/** One Fastify instance per listener, both built from the same route table. */
export function buildServer({ kind, services, log, lifecycle }: ServerOptions): FastifyInstance {
  const app = Fastify({ loggerInstance: log, logController: new LogController({ disableRequestLogging: true }) });
  app.decorateRequest('input', null);
  registerHealth(app, lifecycle, services.ping);
  for (const { operation, bound } of routesFor(kind)) bind(app, operation, bound, { services, log });
  return app;
}
