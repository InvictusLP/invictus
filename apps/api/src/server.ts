import Fastify, { type FastifyBaseLogger, type FastifyInstance, LogController } from 'fastify';
import { bind } from './http/bind.ts';
import { registerContext, requestId } from './http/context.ts';
import { registerCsrf } from './http/csrf.ts';
import { type Lifecycle, registerHealth } from './http/health.ts';
import { registerProblems } from './http/problem.ts';
import { registerShed } from './http/shed.ts';
import { type ListenerKind, routesFor } from './routes.ts';
import type { Services } from './services.ts';
import type { ApiSettings } from './settings.ts';

export type ServerOptions = {
  readonly kind: ListenerKind;
  readonly services: Services;
  readonly log: FastifyBaseLogger;
  readonly lifecycle: Lifecycle;
  readonly settings: () => ApiSettings;
  /** The only origin that may write on the public listener. */
  readonly webOrigin: string;
};

/** One Fastify instance per listener, both built from the same route table. */
export async function buildServer({
  kind,
  services,
  log,
  lifecycle,
  settings,
  webOrigin,
}: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: log,
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: (request) => requestId(request.headers),
  });
  app.decorateRequest('input', null);
  registerProblems(app);
  registerContext(app);
  await registerShed(app, services.pool, () => settings()['api.shed']);
  if (kind === 'public') registerCsrf(app, webOrigin);
  registerHealth(app, lifecycle, services.ping);
  for (const { operation, bound } of routesFor(kind)) bind(app, operation, bound, { services, log });
  return app;
}
