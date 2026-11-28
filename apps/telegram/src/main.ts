import { EnvError } from '@invictus/config';
import { createLogger } from '@invictus/observability';
import { apiClient, deliveryClient } from './api/client.ts';
import { startDelivery } from './delivery/run.ts';
import { telegramSender } from './delivery/telegram.ts';
import { loadEnv } from './env.ts';
import { buildServer } from './server.ts';

try {
  const env = loadEnv();
  const log = createLogger({
    service: 'telegram',
    role: 'telegram',
    version: process.env.npm_package_version ?? '0',
    env: env.INVICTUS_ENV,
    secrets: [
      env.TELEGRAM_WEBHOOK_SECRET,
      env.SERVICE_TOKEN,
      ...(env.TELEGRAM_BOT_TOKEN ? [env.TELEGRAM_BOT_TOKEN] : []),
    ],
  });
  const link = { origin: env.API_INTERNAL_URL, token: env.SERVICE_TOKEN, timeoutMs: env.API_TIMEOUT_MS };
  const app = buildServer({ webhookSecret: env.TELEGRAM_WEBHOOK_SECRET, api: apiClient(link) });
  // Delivery needs the bot token; without it nothing is sent and every message stays pending at the api (closed).
  const delivery = env.TELEGRAM_BOT_TOKEN
    ? startDelivery({
        api: deliveryClient(link),
        send: telegramSender({ token: env.TELEGRAM_BOT_TOKEN, timeoutMs: env.API_TIMEOUT_MS }),
        pollMs: env.DELIVERY_POLL_MS,
        onError: () => log.warn('delivery pass failed'),
        onPass: ({ sent, dropped }) => sent + dropped > 0 && log.info({ sent, dropped }, 'delivered'),
      })
    : null;
  if (!delivery) log.warn('no bot token: deliveries are not sent');
  await app.listen({ host: env.TELEGRAM_HOST, port: env.TELEGRAM_PORT });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      Promise.all([delivery?.stop(), app.close()]).then(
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
