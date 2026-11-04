import type { FastifyBaseLogger } from 'fastify';
import type { Lifecycle } from './http/health.ts';
import type { Services } from './services.ts';

export type StopOptions = {
  readonly lifecycle: Lifecycle;
  readonly servers: readonly { close: () => Promise<unknown> }[];
  readonly drainTimeoutMs: number;
  /** Stops the settings refresh. */
  readonly stopSettings: () => void;
  readonly services: Pick<Services, 'close'>;
  readonly flushTelemetry: () => Promise<{ flushed: boolean }>;
  readonly log: FastifyBaseLogger;
};

/**
 * Readiness goes false first so the proxy stops sending work; then the listeners drain within the bound, the stores
 * close and telemetry is flushed. Every step runs whatever the one before did. Returns the exit code: 1 when the
 * drain timed out or a step failed; an unflushed telemetry only warns, since a collector that is down must not turn a
 * clean drain into a failed exit.
 */
export async function stop(options: StopOptions): Promise<number> {
  const { lifecycle, servers, drainTimeoutMs, stopSettings, services, flushTelemetry, log } = options;
  let code = 0;
  lifecycle.draining = true;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(resolve, drainTimeoutMs, 'timeout');
  });
  const drained = Promise.all(servers.map((server) => server.close())).then(() => 'closed' as const);
  try {
    if ((await Promise.race([drained, timeout])) === 'timeout') {
      log.error({ drainTimeoutMs }, 'drain timed out');
      code = 1;
    }
  } catch (error) {
    log.error({ err: error }, 'closing listeners failed');
    code = 1;
  } finally {
    clearTimeout(timer);
  }
  stopSettings();
  try {
    await services.close();
  } catch (error) {
    log.error({ err: error }, 'closing services failed');
    code = 1;
  }
  const { flushed } = await flushTelemetry();
  if (!flushed) log.warn('telemetry was not flushed');
  return code;
}
