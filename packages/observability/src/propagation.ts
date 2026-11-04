import {
  type Context,
  context,
  isSpanContextValid,
  type Link,
  ROOT_CONTEXT,
  type Span,
  type SpanOptions,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

type Carrier = Record<string, string>;

// W3C `traceparent` and `tracestate` only: baggage never leaves the process, so no field of it can reach a header,
// an outbox row or a job. An explicit propagator keeps these functions independent of what the SDK registered.
const w3c = new W3CTraceContextPropagator();
const getter = {
  get: (carrier: Carrier, key: string) => carrier[key],
  keys: (carrier: Carrier) => Object.keys(carrier),
};
const setter = {
  set: (carrier: Carrier, key: string, value: string) => {
    carrier[key] = value;
  },
};

/** Writes the active trace into `carrier` (headers, or any string map). */
export function injectTrace(carrier: Carrier, from: Context = context.active()): void {
  w3c.inject(from, carrier, setter);
}

/** The context a `traceparent` carrier describes; `ROOT_CONTEXT` when it holds none or an invalid one. */
export function extractTrace(carrier: Readonly<Record<string, string | undefined>>): Context {
  const present: Carrier = {};
  for (const [key, value] of Object.entries(carrier)) if (value !== undefined) present[key] = value;
  return w3c.extract(ROOT_CONTEXT, present, getter);
}

/** The active trace as a `traceparent` string, for an outbox row or a job payload; absent outside a trace. */
export function currentTraceparent(from: Context = context.active()): string | undefined {
  const carrier: Carrier = {};
  injectTrace(carrier, from);
  return carrier.traceparent;
}

/** A span link to the trace in `traceparent`; absent when the string is not a valid one. */
export function linkFromTraceparent(traceparent: string | null | undefined): Link | undefined {
  if (!traceparent) return undefined;
  const spanContext = trace.getSpanContext(extractTrace({ traceparent }));
  return spanContext && isSpanContextValid(spanContext) ? { context: spanContext } : undefined;
}

/**
 * Runs `fn` in a span of a new trace linked to the one in `traceparent`: a job retried for an hour does not hold its
 * request's trace open, yet one click goes from the job to the request. The span ends, with an error recorded.
 */
export async function withLinkedSpan<T>(
  name: string,
  traceparent: string | null | undefined,
  fn: (span: Span) => Promise<T>,
  options: Omit<SpanOptions, 'links' | 'root'> = {},
): Promise<T> {
  const link = linkFromTraceparent(traceparent);
  const span = trace.getTracer('invictus').startSpan(name, { ...options, root: true, links: link ? [link] : [] });
  try {
    return await context.with(trace.setSpan(context.active(), span), () => fn(span));
  } catch (error) {
    span.recordException(error instanceof Error ? error : String(error));
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}
