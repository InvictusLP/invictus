import { trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogSink, createSentryCapture, createTestTelemetry } from '../tests/index.ts';
import { createLogger, currentTraceparent, registerGauge, runWithContext, startUnit, withLinkedSpan } from './index.ts';
import { startTelemetry, type Telemetry } from './telemetry.ts';

const SECRET = 'https://user:password@example.com/canary-value-0123456789abcdef';
const harness = createTestTelemetry();
const sentry = createSentryCapture();
let telemetry: Telemetry;

beforeAll(() => {
  telemetry = startTelemetry({
    service: 'api',
    role: 'api',
    version: '1.2.3',
    env: 'local',
    secrets: [SECRET],
    sentryDsn: 'https://public@example.invalid/1',
    sentryTransport: sentry.transport,
    ...harness.options,
  });
});
afterAll(() => telemetry.shutdown());

describe('one trace across request, outbox and job', () => {
  it('shares one trace id in the log lines, links the job span, and sends Sentry the error once without spans', async () => {
    const sink = createLogSink();
    const log = createLogger({
      service: 'api',
      role: 'api',
      version: '1.2.3',
      env: 'local',
      secrets: [SECRET],
      destination: sink.destination,
    });
    const tracer = trace.getTracer('test');

    let outboxTrace: string | undefined;
    let requestTraceId = '';
    await tracer.startActiveSpan('POST /v1/orders', async (request) => {
      requestTraceId = request.spanContext().traceId;
      await runWithContext({ op: 'createOrder' }, async () => {
        const unit = startUnit(log, 'request');
        outboxTrace = currentTraceparent();
        unit.add({ note: `secret ${SECRET}` });
        unit.end();
        Sentry.captureException(new Error(`boom ${SECRET}`));
      });
      request.end();
    });
    expect(outboxTrace).toContain(requestTraceId);

    await withLinkedSpan('job', outboxTrace, async (span) => {
      log.info({ job: 'dispatch' }, 'job line');
      expect(span.spanContext().traceId).not.toBe(requestTraceId);
    });
    await Sentry.flush(1000);

    const [requestLine, jobLine] = sink.lines();
    expect(requestLine?.trace_id).toBe(requestTraceId);
    expect(requestLine?.op).toBe('createOrder');
    expect(jobLine?.trace_id).not.toBe(requestTraceId);
    expect(sink.raw.join('')).not.toContain(SECRET);

    const spans = harness.spans.getFinishedSpans();
    const job = spans.find((s) => s.name === 'job');
    expect(job?.links.map((l) => l.context.traceId)).toEqual([requestTraceId]);

    const events = sentry.items.filter((i) => i.type === 'event');
    expect(events).toHaveLength(1);
    const event = events[0]?.payload as { tags?: Record<string, string>; contexts?: { trace?: { trace_id?: string } } };
    expect(event.tags?.trace_id).toBe(requestTraceId);
    expect(JSON.stringify(event)).not.toContain('canary-value-0123456789abcdef');
    expect(sentry.items.some((i) => i.type === 'transaction' || i.type === 'span')).toBe(false);
  });
});

describe('gauges', () => {
  it('drops an observation outside its enum and keeps the others', async () => {
    const meter = (await import('@opentelemetry/api')).metrics.getMeter('test');
    registerGauge(meter, { name: 'test.ok', description: 'd', unit: '1', labels: { chain: ['eip155:1'] } }, () => [
      { labels: { chain: 'eip155:1' }, value: 3 },
    ]);
    const recorded = await harness.collectMetrics();
    expect(recorded.get('test.ok')).toEqual([{ attributes: { chain: 'eip155:1' }, value: 3 }]);

    registerGauge(meter, { name: 'test.mixed', description: 'd', unit: '1', labels: { chain: ['eip155:1'] } }, () => [
      { labels: { chain: 'eip155:1' }, value: 1 },
      { labels: { chain: 'eip155:999' as never }, value: 2 },
    ]);
    expect((await harness.collectMetrics()).get('test.mixed')).toEqual([
      { attributes: { chain: 'eip155:1' }, value: 1 },
    ]);
  });
});

describe('span export', () => {
  it('redacts attributes, exception events and the status message before they reach the exporter', async () => {
    const { redactingExporter } = await import('./spans.ts');
    const { InMemorySpanExporter, TracerProvider, SimpleSpanProcessor } = await import('@opentelemetry/sdk-trace');
    const sink = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: redactingExporter(sink, [SECRET]) })],
    });
    const span = provider.getTracer('t').startSpan('call');
    span.setAttribute('url.full', `https://rpc.example/v2/0123456789abcdef0123456789?dkey=${SECRET}`);
    span.setAttribute('ok', 'plain');
    span.setAttribute('target', SECRET);
    span.recordException(new Error(`failed with ${SECRET}`));
    span.setStatus({ code: 2, message: `bad ${SECRET}` });
    span.end();
    await provider.forceFlush();
    const [exported] = sink.getFinishedSpans();
    expect(exported?.name).toBe('call');
    expect(exported?.attributes.ok).toBe('plain');
    const seen = JSON.stringify([exported?.attributes, exported?.events, exported?.status]);
    expect(seen).not.toContain('canary-value-0123456789abcdef');
    expect(seen).not.toContain('0123456789abcdef0123456789');
  });
});
