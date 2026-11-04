import pino, { type DestinationStream, type TransportTargetOptions } from 'pino';

export type LogTransportOptions = {
  /** The local Collector's OTLP/gRPC address, e.g. `http://127.0.0.1:4317`. */
  readonly endpoint: string;
  readonly service: string;
  readonly role: string;
  readonly version: string;
  readonly env: string;
};

/** The targets of a log destination: stdout, and the Collector over OTLP/gRPC, each in a worker thread. */
export function logTransportTargets(options: LogTransportOptions): TransportTargetOptions[] {
  const { endpoint, service, role, version, env } = options;
  return [
    { target: 'pino/file', level: 'trace', options: { destination: 1 } },
    {
      target: 'pino-opentelemetry-transport',
      level: 'trace',
      options: {
        loggerName: service,
        serviceVersion: version,
        resourceAttributes: {
          'service.name': service,
          'service.version': version,
          'deployment.environment.name': env,
          'invictus.role': role,
        },
        logRecordProcessorOptions: {
          recordProcessorType: 'batch',
          exporterOptions: { protocol: 'grpc', grpcExporterOptions: { url: endpoint } },
        },
      },
    },
  ];
}

/** Pass to `createLogger` as `destination`; the logger redacts before anything reaches it. */
export const createLogDestination = (options: LogTransportOptions): DestinationStream =>
  pino.transport({ targets: logTransportTargets(options) });
