// Loaded first with `node --import`, so the instrumentation patches every module the app imports after it.
import { startTelemetry } from '@invictus/observability/telemetry';
import { loadEnv } from './env.ts';

const env = loadEnv();
const telemetry = startTelemetry({
  service: 'api',
  role: 'api',
  version: process.env.npm_package_version ?? '0',
  env: env.INVICTUS_ENV,
  secrets: [
    env.SERVICE_TOKEN,
    ...(env.TURNSTILE_SECRET ? [env.TURNSTILE_SECRET] : []),
    ...(env.SENTRY_DSN ? [env.SENTRY_DSN] : []),
  ],
  ...(env.SENTRY_DSN ? { sentryDsn: env.SENTRY_DSN } : {}),
  ...(env.OTEL_EXPORTER_OTLP_ENDPOINT ? { endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT } : {}),
});
export const shutdownTelemetry = () => telemetry.shutdown();
