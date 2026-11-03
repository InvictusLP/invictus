import type { ExportResult } from '@opentelemetry/core';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { redact, redactText } from './redact.ts';

type Exporter = {
  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void;
  shutdown(): Promise<void>;
};

// Attributes (a request's `url.full`, a query string) and exception events (message, stack) are free text a provider
// or an error can fill with a key: they pass `redact` before they leave the process, as log lines and Sentry events do.
const safe = (span: ReadableSpan, secrets: readonly string[]): ReadableSpan =>
  new Proxy(span, {
    get(target, property) {
      if (property === 'attributes') return redact(target.attributes, secrets);
      if (property === 'events') {
        return target.events.map((event) => ({ ...event, attributes: redact(event.attributes, secrets) }));
      }
      if (property === 'status') {
        const { status } = target;
        return status.message === undefined ? status : { ...status, message: redactText(status.message, secrets) };
      }
      return Reflect.get(target, property, target) as unknown;
    },
  });

/** Wraps a span exporter so every span is redacted before it is exported. */
export function redactingExporter<E extends Exporter>(exporter: E, secrets: readonly string[]): Exporter {
  return {
    export: (spans, done) =>
      exporter.export(
        spans.map((span) => safe(span, secrets)),
        done,
      ),
    shutdown: () => exporter.shutdown(),
  };
}
