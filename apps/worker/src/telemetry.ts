// Loaded first with `node --import`, so the instrumentation patches every module the app imports after it.
import { startTelemetry } from '@invictus/observability/telemetry';
import { loadEnv } from './env.ts';

const env = loadEnv();
const telemetry = startTelemetry({
  service: 'worker',
  role: env.WORKER_ROLES.join(','),
  version: process.env.npm_package_version ?? '0',
  env: env.INVICTUS_ENV,
  ...(env.OTEL_EXPORTER_OTLP_ENDPOINT ? { endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT } : {}),
});
export const shutdownTelemetry = () => telemetry.shutdown();
