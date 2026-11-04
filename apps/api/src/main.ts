import { EnvError, loadSettings } from '@invictus/config';
import { createLogger } from '@invictus/observability';
import { loadEnv } from './env.ts';
import type { Lifecycle } from './http/health.ts';
import { buildServer } from './server.ts';
import { createServices } from './services.ts';
import { defaultSettings, settingsSchemas } from './settings.ts';
import { shutdownTelemetry } from './telemetry.ts';

const SETTINGS_REFRESH_MS = 30_000;

try {
  const env = loadEnv();
  const log = createLogger({
    service: 'api',
    role: 'api',
    version: process.env.npm_package_version ?? '0',
    env: env.INVICTUS_ENV,
    secrets: [env.SERVICE_TOKEN],
  });
  const services = createServices(env);
  const settings = await loadSettings({
    schemas: settingsSchemas,
    defaults: defaultSettings,
    read: services.readSettings,
    onInvalid: (key) => log.warn({ key }, 'setting missing or invalid, default used'),
    onError: (error) => log.error({ err: error }, 'settings refresh failed'),
    refreshMs: SETTINGS_REFRESH_MS,
  });
  const lifecycle: Lifecycle = { draining: false };
  const listeners = [
    { kind: 'public', port: env.API_PUBLIC_PORT },
    { kind: 'internal', port: env.API_INTERNAL_PORT },
  ] as const;
  const servers = await Promise.all(
    listeners.map(({ kind }) =>
      buildServer({
        kind,
        services,
        log,
        lifecycle,
        settings: settings.current,
        webOrigin: env.WEB_ORIGIN,
        serviceToken: env.SERVICE_TOKEN,
        env: env.INVICTUS_ENV,
        ...(env.API_TRUST_PROXY ? { trustProxy: env.API_TRUST_PROXY } : {}),
      }),
    ),
  );
  await Promise.all(
    listeners.map(({ port }, i) => servers[i]?.listen({ host: env.API_HOST, port }) ?? Promise.resolve()),
  );

  // Readiness goes false first so the proxy stops sending work; then the listeners drain within the settings' bound.
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      lifecycle.draining = true;
      const drain = settings.current()['api.runtime'].drainTimeoutMs;
      const closed = Promise.all(servers.map((server) => server.close()));
      const timeout = new Promise<'timeout'>((resolve) => setTimeout(resolve, drain, 'timeout').unref());
      if ((await Promise.race([closed.then(() => 'closed' as const), timeout])) === 'timeout') {
        log.error({ drainTimeoutMs: drain }, 'drain timed out');
        process.exitCode = 1;
      }
      settings.stop();
      await services.close();
      await shutdownTelemetry();
    })();
    return stopping;
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      stop().then(() => process.exit());
    });
  }
  log.info({ public: env.API_PUBLIC_PORT, internal: env.API_INTERNAL_PORT }, 'listening');
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
