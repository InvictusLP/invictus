import underPressure from '@fastify/under-pressure';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.ts';
import type { ApiSettings } from '../settings.ts';
import { AppError } from './problem.ts';

/**
 * Refuses new work with a 503 and `Retry-After` while the event loop lags, the heap is large or requests wait for a
 * database connection, so an overloaded process answers fast instead of slowly. Probes stay answerable.
 */
export async function registerShed(
  app: FastifyInstance,
  pool: Pick<Services['pool'], 'waitingCount'>,
  settings: () => ApiSettings['api.shed'],
): Promise<void> {
  const { maxEventLoopDelayMs, maxHeapUsedBytes } = settings();
  await app.register(underPressure, {
    maxEventLoopDelay: maxEventLoopDelayMs,
    maxHeapUsedBytes,
    // The handler below decides, so the answer is a problem and the limits can change with the settings.
    pressureHandler: () => undefined,
  });
  app.addHook('onRequest', async (request) => {
    if (request.url === '/livez' || request.url === '/readyz') return;
    const { maxPoolWaiting, retryAfterSeconds } = settings();
    if (app.isUnderPressure() || pool.waitingCount > maxPoolWaiting) {
      throw new AppError(503, 'overloaded', 'Service overloaded', { retryAfterSeconds });
    }
  });
}
