# observability

The logger and what keeps secrets out of it, the injectable clock, trace propagation, metric helpers and the start of
the OpenTelemetry SDK and Sentry (`./telemetry`, loaded first with `node --import`).

## Commands

```sh
pnpm --filter @invictus/observability check-types
pnpm --filter @invictus/observability test
```

## Rules here

- `observability` imports nothing from the workspace. `pnpm run boundaries` enforces it.
- Every argument of every log call goes through `redact` before pino sees it; nothing writes to the output around the
  logger.
- A secret never reaches a log, a metric label or an error message. The caller passes the
  values of its secret variables to `createLogger`; URL userinfo, key-bearing paths and query strings, and
  credential-named fields are removed whether or not they are listed.
- Time comes from a `Clock`, so a test fixes it.
- Span attributes and exception events pass `redact` before export (`spans.ts`).
- Every span is recorded (`ParentBased(AlwaysOn)`); the Collector decides which to keep. Sentry gets errors only, each
  tagged with the active `trace_id`, and no span.
- Trace context crosses a process only as W3C `traceparent` and `tracestate`, in headers, outbox rows and job payloads;
  baggage never leaves the process. A job's span is a new trace linked to the one it came from.
- A metric label takes only values of its declared enum; an observation outside it is dropped, never a new series.
- `./telemetry` registers the module loader hook first; without it nothing under ES modules is instrumented.
  `src/entry.test.ts` starts a real process with `node --import` to prove it.
- Tests use the in-memory exporters from `@invictus/observability/tests`; nothing in a test reaches the network (the
  entry test's server and client talk over a unix socket).

## Lessons learned

- None yet.
