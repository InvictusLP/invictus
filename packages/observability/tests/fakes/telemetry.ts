import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import type { NodeOptions } from '@sentry/node';
import type { TelemetryOptions } from '../../src/telemetry.ts';

/** In-memory exporters for `startTelemetry`: nothing leaves the process, and a test reads what was recorded. */
export function createTestTelemetry() {
  const spans = new InMemorySpanExporter();
  const processor = new SimpleSpanProcessor({ exporter: spans });
  const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  // The interval is far beyond a test's life: `collectMetrics` exports on demand.
  const reader = new PeriodicExportingMetricReader({ exporter: metricExporter, exportIntervalMillis: 3_600_000 });
  return {
    spans,
    options: {
      spanProcessors: [processor],
      metricReaders: [reader],
    } satisfies Pick<TelemetryOptions, 'spanProcessors' | 'metricReaders'>,
    /**
     * Resolves when every ended span has reached `spans`. The processor waits for the resource's detectors before it
     * exports, so a span is in `spans` some time after it ends, longer on a loaded machine.
     */
    flushSpans: () => processor.forceFlush(),
    /** The metrics recorded so far, by instrument name. */
    async collectMetrics(): Promise<Map<string, { attributes: Record<string, unknown>; value: unknown }[]>> {
      await reader.forceFlush();
      const byName = new Map<string, { attributes: Record<string, unknown>; value: unknown }[]>();
      for (const resourceMetrics of metricExporter.getMetrics()) {
        for (const scope of resourceMetrics.scopeMetrics) {
          for (const metric of scope.metrics) {
            byName.set(
              metric.descriptor.name,
              metric.dataPoints.map((point) => ({ attributes: { ...point.attributes }, value: point.value })),
            );
          }
        }
      }
      return byName;
    },
  };
}

/** A Sentry transport that keeps every envelope item instead of sending it. */
export function createSentryCapture() {
  const items: { type: string; payload: Record<string, unknown> }[] = [];
  const transport = (): ReturnType<NonNullable<NodeOptions['transport']>> => ({
    send: (envelope) => {
      for (const [header, payload] of envelope[1]) {
        items.push({ type: String((header as { type?: string }).type), payload: payload as Record<string, unknown> });
      }
      return Promise.resolve({});
    },
    flush: () => Promise.resolve(true),
  });
  return { items, transport };
}

/** A log destination that parses each line, to assert on fields. */
export function createLogSink() {
  const raw: string[] = [];
  return {
    destination: { write: (line: string) => void raw.push(line) },
    raw,
    lines: (): Record<string, unknown>[] => raw.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}
