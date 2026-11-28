// The logger, what keeps secrets out of it, the clock, trace propagation and metrics. Imports nothing from the
// workspace. The SDK and Sentry start from `./telemetry`, which a process loads before anything else.

export { type Clock, systemClock } from './clock.ts';
export { currentContext, runWithContext, type WorkContext } from './context.ts';
export { createLogger, type LoggerOptions } from './logger.ts';
export {
  type DomainSources,
  DURATION_BUCKETS_MS,
  durationHistogram,
  type GaugeDefinition,
  type LabelEnums,
  type Observation,
  observePool,
  type PoolCounts,
  registerDomainGauges,
  registerGauge,
} from './metrics.ts';
export { type ProbeOptions, serveProbes } from './probes.ts';
export {
  currentTraceparent,
  extractTrace,
  injectTrace,
  linkFromTraceparent,
  withLinkedSpan,
} from './propagation.ts';
export { pseudonym } from './pseudonym.ts';
export { redact, redactText } from './redact.ts';
export { logSecurityEvent, SECURITY_EVENTS, type SecurityEvent, type SecurityFields, userOf } from './security.ts';
export { createLogDestination, type LogTransportOptions, logTransportTargets } from './transport.ts';
export { startUnit, type Unit } from './unit.ts';
