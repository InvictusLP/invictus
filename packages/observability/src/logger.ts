import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino, { type Bindings, type ChildLoggerOptions, type DestinationStream, type Logger } from 'pino';
import { type Clock, systemClock } from './clock.ts';
import { currentContext } from './context.ts';
import { redact } from './redact.ts';

export type LoggerOptions = {
  readonly service: string;
  readonly role: string;
  readonly version: string;
  /** `INVICTUS_ENV`. */
  readonly env: string;
  /** Values of the process's secret variables, removed wherever they appear. */
  readonly secrets?: readonly string[];
  readonly level?: string;
  readonly clock?: Clock;
  /** Defaults to stdout. */
  readonly destination?: DestinationStream;
};

/** pino JSON whose every argument goes through `redact` before it is written. */
export function createLogger(options: LoggerOptions): Logger {
  const { service, role, version, env, secrets = [], level = 'info', clock = systemClock, destination } = options;
  const safe = (arg: unknown): unknown => redact(arg instanceof Error ? { err: arg } : arg, secrets);
  const logger = pino(
    {
      level,
      base: { service, role, version, env },
      // `redact` already turned an error into a plain `err` object; pino's own serializer would rename its type.
      serializers: { err: (err: unknown) => err },
      timestamp: () => `,"time":${clock.now()}`,
      // The active span and the unit of work join every line to its trace; neither is a caller's argument.
      mixin: () => {
        const span = trace.getActiveSpan()?.spanContext();
        const joined = span && isSpanContextValid(span) ? { trace_id: span.traceId, span_id: span.spanId } : {};
        return redact({ ...joined, ...currentContext() }, secrets) as object;
      },
      hooks: {
        logMethod(args, method) {
          method.apply(this, args.map(safe) as Parameters<typeof method>);
        },
      },
    },
    destination,
  );
  return harden(logger, secrets);
}

/** Bindings are fields too, whether given to `child` or `setBindings`: redact them, in every child of a child. */
function harden(logger: Logger, secrets: readonly string[]): Logger {
  const child = logger.child.bind(logger) as unknown as (bindings: Bindings, options?: ChildLoggerOptions) => Logger;
  const hardened = (bindings: Bindings, options?: ChildLoggerOptions): Logger =>
    harden(child(redact(bindings, secrets) as Bindings, options), secrets);
  logger.child = hardened as unknown as Logger['child'];
  const setBindings = logger.setBindings.bind(logger);
  logger.setBindings = (bindings) => setBindings(redact(bindings, secrets) as Bindings);
  return logger;
}
