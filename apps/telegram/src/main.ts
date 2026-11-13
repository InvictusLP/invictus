import { EnvError } from '@invictus/config';
import { createLogger } from '@invictus/observability';
import { apiClient } from './api/client.ts';
import { loadEnv } from './env.ts';
import { buildServer } from './server.ts';

try {
  const env = loadEnv();
  const log = createLogger({
    service: 'telegram',
    role: 'telegram',
    version: process.env.npm_package_version ?? '0',
    env: env.INVICTUS_ENV,
    secrets: [env.TELEGRAM_WEBHOOK_SECRET, env.SERVICE_TOKEN],
  });
  const app = buildServer({
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
    api: apiClient({ origin: env.API_INTERNAL_URL, token: env.SERVICE_TOKEN, timeoutMs: env.API_TIMEOUT_MS }),
  });
  await app.listen({ host: env.TELEGRAM_HOST, port: env.TELEGRAM_PORT });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      app.close().then(
        () => process.exit(0),
        (error) => {
          log.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
    });
  }
  log.info({ port: env.TELEGRAM_PORT }, 'listening');
} catch (error) {
  // A bad environment names its variables and never their values.
  console.error(error instanceof EnvError ? error.message : 'telegram failed to start');
  process.exit(1);
}
