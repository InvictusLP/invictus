import cookie from '@fastify/cookie';
import { invictusEnv } from '@invictus/contracts/internal';
import { livePort } from '@invictus/data';
import { durationHistogram, observePool, systemClock } from '@invictus/observability';
import { metrics } from '@opentelemetry/api';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, LogController } from 'fastify';
import { privateDb } from './auth/db.ts';
import type { IdentityDirectory } from './auth/identity-directory.ts';
import { openSession } from './auth/open-session.ts';
import type { SignInChecks } from './auth/sign-in.ts';
import type { TelegramKeys } from './auth/telegram-keys.ts';
import { registerTouch } from './auth/touch.ts';
import type { WalletDirectory } from './auth/wallet-directory.ts';
import { createResponseCache } from './cache/store.ts';
import { registerAccessLog } from './http/access-log.ts';
import { bind } from './http/bind.ts';
import { registerBrowser } from './http/browser.ts';
import { registerContext, requestId } from './http/context.ts';
import { registerCspReports } from './http/csp-report.ts';
import { registerCsrf } from './http/csrf.ts';
import { registerDocs } from './http/docs.ts';
import { createGate, registerGate } from './http/gate.ts';
import { type Lifecycle, registerHealth } from './http/health.ts';
import { registerOperationMetrics } from './http/metrics.ts';
import { registerProblems } from './http/problem.ts';
import { registerRequire } from './http/require.ts';
import { registerShed } from './http/shed.ts';
import { createAttention } from './live/attention.ts';
import { createHub } from './live/hub.ts';

import { poolOfTopic } from './live/topic.ts';
import { readUsdModel } from './live/usd.ts';
import { registerLive } from './procedures/live/socket.ts';
import { type ListenerKind, routesFor, STREAMED } from './routes.ts';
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
  /** The API's own public origin, for the `servers` of the served OpenAPI document. */
  readonly publicOrigin?: string;
  readonly serviceToken: string;
  readonly env: string;
  readonly trustProxy?: string;
  /** The sign-in checks; absent refuses every sign-in. */
  readonly signIn?: SignInChecks;
  /** The vendor's wallets of a user; absent refuses registering a wallet. */
  readonly walletDirectory?: WalletDirectory;
  /** The vendor's linked logins of a user; absent refuses the sync of identities. */
  readonly identityDirectory?: IdentityDirectory;
  /** The keys a Telegram user and chat are stored under; absent refuses linking a chat. */
  readonly telegramKeys?: TelegramKeys;
};

/** One Fastify instance per listener, both built from the same route table. */
export async function buildServer({
  kind,
  services,
  log,
  lifecycle,
  settings,
  webOrigin,
  publicOrigin,
  serviceToken,
  env,
  trustProxy,
  signIn,
  walletDirectory,
  identityDirectory,
  telegramKeys,
}: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: log,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: trustProxy ?? false,
    bodyLimit: settings()['api.runtime'].maxBodyBytes,
    genReqId: (request) => requestId(request.headers),
  });
  app.decorateRequest('input', null);
  app.decorateRequest('caller', null as never);
  app.decorateRequest('idempotency', null as never);
  app.decorateRequest('cacheResult', null as never);
  if (kind === 'public') await app.register(cookie);
  registerProblems(app);
  await registerBrowser(app, { kind, webOrigin, corsMaxAgeSeconds: settings()['api.cors'].maxAgeSeconds });
  registerContext(app);
  registerAccessLog(app, () => settings()['api.log'].readSampleOneIn);
  const meter = metrics.getMeter('invictus-api');
  registerOperationMetrics(
    app,
    durationHistogram(meter, 'invictus.api.operation.duration', 'Time to answer a request of an operation'),
  );
  observePool(meter, services.pool);
  await registerShed(app, services.pool, () => settings()['api.shed']);
  if (kind === 'public') registerCsrf(app, webOrigin);
  registerHealth(app, lifecycle, services.ping);
  if (kind === 'public') {
    await registerDocs(app, {
      publicOrigin,
      gate: createGate(services.redis, env, () => settings()['api.gate']),
      cost: () => settings()['api.gate'].readCost,
    });
    registerCspReports(app, { log, settings: () => settings()['api.csp'], now: systemClock.now });
  }
  const routes = routesFor(kind);
  const operations = new Map(routes.map(({ operation }) => [operation.operationId, operation]));
  registerGate(app, {
    kind,
    redis: services.redis,
    env,
    settings: () => settings()['api.gate'],
    serviceToken,
    operations,
  });
  registerRequire(app, operations);
  registerTouch(app, {
    redis: services.redis,
    env,
    db: privateDb(services.pool),
    now: systemClock.now,
    tombstoneMs: () => settings()['api.gate'].sessionAbsoluteMs,
  });
  const cache = createResponseCache(() => settings()['api.cache']);
  const attention = createAttention({
    port: livePort(services.redis),
    env: invictusEnv.parse(env),
    now: systemClock.now,
    settings: () => settings()['api.attention'],
  });
  for (const { operation, bound } of routes)
    if (!(STREAMED as readonly string[]).includes(operation.operationId))
      bind(
        app,
        operation,
        bound,
        {
          services,
          webOrigin,
          log,
          settings,
          clock: systemClock,
          attention,
          env,
          ...(signIn && {
            signIn: {
              checks: signIn,
              open: (request, beforeRevoke) => openSession(services.pool, request, beforeRevoke),
            },
          }),
          ...(walletDirectory && { walletDirectory }),
          ...(identityDirectory && { identityDirectory }),
          ...(telegramKeys && { telegramKeys }),
        },
        cache,
      );
  const live = operations.get('streamLiveEvents');
  if (kind === 'public' && live)
    await registerLive(app, {
      operation: live,
      webOrigin,
      settings: () => settings()['api.live'],
      clock: systemClock,
      hub: createHub({
        redis: services.redis,
        env: invictusEnv.parse(env),
        settings: () => settings()['api.live'],
        now: systemClock.now,
        resolve: (topic) => poolOfTopic(services.pool, topic, settings()['api.market'].candlePlaces),
        model: (poolId) => readUsdModel(services.pool, poolId),
        attention,
        log,
      }),
    });
  return app;
}
