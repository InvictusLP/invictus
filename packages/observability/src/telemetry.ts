// The loader hook registers before the instrumentations are created and before the application imports what they patch.
import './hooks.ts';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { type IMetricReader, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { AlwaysOnSampler, ParentBasedSampler, type SpanProcessor } from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import * as Sentry from '@sentry/node';
import { redact } from './redact.ts';
import { redactingExporter } from './spans.ts';

export type TelemetryOptions = {
  readonly service: string;
  /** The process role. */
  readonly role: string;
  readonly version: string;
  /** `INVICTUS_ENV`. */
  readonly env: string;
  /** The local Collector's OTLP/gRPC address; the only place telemetry goes. */
  readonly endpoint?: string;
  /** Values of the process's secret variables, removed from every Sentry event. */
  readonly secrets?: readonly string[];
  /** Absent: Sentry stays off. */
  readonly sentryDsn?: string;
  readonly metricIntervalMs?: number;
  /** Replace the OTLP exporters, for tests. */
  readonly spanProcessors?: SpanProcessor[];
  readonly metricReaders?: IMetricReader[];
  readonly sentryTransport?: NonNullable<Sentry.NodeOptions['transport']>;
};

export type Telemetry = {
  /**
   * Flushes and stops Sentry and the SDK; call last on SIGTERM. It never rejects: telemetry that cannot be delivered
   * (the Collector down) must not fail the process on its way out, so a failed flush is reported as `flushed: false`.
   */
  readonly shutdown: () => Promise<{ flushed: boolean }>;
};

const DEFAULT_ENDPOINT = 'http://127.0.0.1:4317';

const FLUSH_TIMEOUT_MS = 2000;
// Health checks make no span: they are most requests and say nothing.
const HEALTH_PATHS = new Set(['/livez', '/readyz']);

/**
 * Starts the OpenTelemetry SDK, then Sentry on top of it. Load it first, before any instrumented module:
 * `node --import` a file that calls it. Every span is recorded (the Collector decides which to keep); Sentry gets
 * errors only, each carrying the active trace id, and no span.
 */
export function startTelemetry(options: TelemetryOptions): Telemetry {
  const { service, role, version, env, secrets = [] } = options;
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: service,
      [ATTR_SERVICE_VERSION]: version,
      'deployment.environment.name': env,
      'invictus.role': role,
    }),
    sampler: new ParentBasedSampler({ root: new AlwaysOnSampler() }),
    ...(options.spanProcessors
      ? { spanProcessors: options.spanProcessors }
      : { traceExporter: redactingExporter(new OTLPTraceExporter({ url: endpoint }), secrets) }),
    metricReaders: options.metricReaders ?? [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: endpoint }),
        exportIntervalMillis: options.metricIntervalMs ?? 15_000,
      }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => HEALTH_PATHS.has(new URL(request.url ?? '/', 'http://x').pathname),
      }),
      new PgInstrumentation(),
      new IORedisInstrumentation(),
      new UndiciInstrumentation(),
      new RuntimeNodeInstrumentation(),
    ],
  });
  sdk.start();

  if (options.sentryDsn !== undefined) {
    Sentry.init({
      dsn: options.sentryDsn,
      release: version,
      environment: env,
      // No `tracesSampleRate`: Sentry records no span. The integration lends it the active OpenTelemetry trace.
      enableOpenTelemetrySetup: false,
      integrations: [Sentry.openTelemetryIntegration()],
      ...(options.sentryTransport ? { transport: options.sentryTransport } : {}),
      beforeSend: (event) => {
        const safe = redact(event, secrets) as Sentry.ErrorEvent;
        const traceId = safe.contexts?.trace?.trace_id;
        return traceId === undefined ? safe : { ...safe, tags: { ...safe.tags, trace_id: traceId } };
      },
    });
  }

  return {
    shutdown: async () => {
      // Without a DSN Sentry never started, and `close` would answer false for a client it never had.
      const sentry = options.sentryDsn === undefined || (await Sentry.close(FLUSH_TIMEOUT_MS).catch(() => false));
      const otel = await sdk.shutdown().then(
        () => true,
        () => false,
      );
      return { flushed: sentry && otel };
    },
  };
}
