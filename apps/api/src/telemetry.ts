// Loaded first with `node --import`, so the instrumentation patches every module the app imports after it.
import { startTelemetry } from '@invictus/observability/telemetry';
import { loadEnv } from './env.ts';

const env = loadEnv();
const telemetry = startTelemetry({
  service: 'api',
  role: 'api',
  version: process.env.npm_package_version ?? '0',
  env: env.INVICTUS_ENV,
});
export const shutdownTelemetry = () => telemetry.shutdown();
