import { EnvError, loadSettings } from '@invictus/config';
import { createLogger } from '@invictus/observability';
import { createPrivyIdentityDirectory } from './auth/identity-directory.ts';
import { signInChecks } from './auth/sign-in.ts';
import { telegramKeysOf } from './auth/telegram-keys.ts';
import { loadEnv } from './env.ts';
import type { Lifecycle } from './http/health.ts';
import { buildServer } from './server.ts';
import { createServices } from './services.ts';
import { defaultSettings, settingsSchemas } from './settings.ts';
import { stop } from './shutdown.ts';
import { shutdownTelemetry } from './telemetry.ts';

const SETTINGS_REFRESH_MS = 30_000;

try {
  const env = loadEnv();
  const log = createLogger({
    service: 'api',
    role: 'api',
    version: process.env.npm_package_version ?? '0',
    env: env.INVICTUS_ENV,
    secrets: [
      env.SERVICE_TOKEN,
      ...(env.TURNSTILE_SECRET ? [env.TURNSTILE_SECRET] : []),
      ...(env.PRIVY_APP_SECRET ? [env.PRIVY_APP_SECRET] : []),
      ...(env.TELEGRAM_SUBJECT_KEY ? [env.TELEGRAM_SUBJECT_KEY] : []),
      ...(env.TELEGRAM_CHAT_KEY ? [env.TELEGRAM_CHAT_KEY] : []),
    ],
  });
  const services = createServices(env, log);
  const checks = signInChecks(env);
  const identityDirectory =
    env.PRIVY_APP_ID && env.PRIVY_APP_SECRET
      ? createPrivyIdentityDirectory({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET })
      : undefined;
  const telegramKeys = telegramKeysOf(env);
  if (!telegramKeys) log.warn('linking Telegram is off: TELEGRAM_SUBJECT_KEY or TELEGRAM_CHAT_KEY is not set');
  if (!checks) log.warn('sign-in is off: PRIVY_APP_ID, PRIVY_JWKS_URL or TURNSTILE_SECRET is not set');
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
        ...(env.API_PUBLIC_ORIGIN ? { publicOrigin: env.API_PUBLIC_ORIGIN } : {}),
        serviceToken: env.SERVICE_TOKEN,
        ...(checks && { signIn: checks }),
        ...(identityDirectory && { identityDirectory }),
        ...(telegramKeys && { telegramKeys }),
        env: env.INVICTUS_ENV,
        ...(env.API_TRUST_PROXY ? { trustProxy: env.API_TRUST_PROXY } : {}),
      }),
    ),
  );
  await Promise.all(
    listeners.map(({ port }, i) => servers[i]?.listen({ host: env.API_HOST, port }) ?? Promise.resolve()),
  );

  let stopping: Promise<number> | undefined;
  const stopOnce = (): Promise<number> => {
    stopping ??= stop({
      lifecycle,
      servers,
      drainTimeoutMs: settings.current()['api.runtime'].drainTimeoutMs,
      stopSettings: settings.stop,
      services,
      flushTelemetry: shutdownTelemetry,
      log,
    });
    return stopping;
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      stopOnce().then((code) => process.exit(code));
    });
  }
  log.info({ public: env.API_PUBLIC_PORT, internal: env.API_INTERNAL_PORT }, 'listening');
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
