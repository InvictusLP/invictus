import type { FastifyInstance } from 'fastify';

/** The process's life cycle as the probes see it. */
export type Lifecycle = { draining: boolean };

/**
 * `/livez`: the process runs. `/readyz`: it should receive work, which is false while draining or when a store does
 * not answer. Both sit outside `/v1`.
 */
export function registerHealth(app: FastifyInstance, lifecycle: Lifecycle, ping: () => Promise<boolean>): void {
  app.get('/livez', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_request, reply) => {
    const ready = !lifecycle.draining && (await ping());
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable' });
  });
}
