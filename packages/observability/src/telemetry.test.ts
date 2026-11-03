import { trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogSink, createSentryCapture, createTestTelemetry } from '../tests/index.ts';
import { createLogger, currentTraceparent, registerGauge, runWithContext, startUnit, withLinkedSpan } from './index.ts';
import { startTelemetry, type Telemetry } from './telemetry.ts';

const SECRET = 'canary-value-0123456789abcdef';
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
    expect(JSON.stringify(event)).not.toContain(SECRET);
    expect(sentry.items.some((i) => i.type === 'transaction' || i.type === 'span')).toBe(false);
  });
});

describe('gauges', () => {
  it('rejects a label outside its enum and records one inside', async () => {
    const meter = (await import('@opentelemetry/api')).metrics.getMeter('test');
    registerGauge(meter, { name: 'test.ok', description: 'd', unit: '1', labels: { chain: ['eip155:1'] } }, () => [
      { labels: { chain: 'eip155:1' }, value: 3 },
    ]);
    const recorded = await harness.collectMetrics();
    expect(recorded.get('test.ok')).toEqual([{ attributes: { chain: 'eip155:1' }, value: 3 }]);

    const throwing = () =>
      registerGauge(meter, { name: 'test.bad', description: 'd', unit: '1', labels: { chain: ['eip155:1'] } }, () => [
        { labels: { chain: 'eip155:999' as never }, value: 1 },
      ]);
    expect(throwing).not.toThrow();
    await harness.collectMetrics();
    expect((await harness.collectMetrics()).has('test.bad')).toBe(false);
  });
});
