// The real OTLP exporters pointed at a socket nothing listens on, as when the Collector is down: one span, then
// shutdown. Prints how shutdown ended as JSON on stdout; a rejection would crash this process instead.
import { trace } from '@opentelemetry/api';
import { startTelemetry } from '../../src/telemetry.ts';

const telemetry = startTelemetry({
  service: 'api',
  role: 'api',
  version: '0',
  env: 'local',
  endpoint: 'unix:///nonexistent/invictus-collector.sock',
});
trace.getTracer('offline').startActiveSpan('work', (span) => span.end());
const started = Date.now();
const result = await telemetry.shutdown();
process.stdout.write(`${JSON.stringify({ ...result, ms: Date.now() - started })}\n`);
