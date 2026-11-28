import type { Histogram } from '@opentelemetry/api';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerOperationMetrics } from './metrics.ts';

type Recorded = { value: number; attributes: Record<string, unknown> };
const recorder = (): { histogram: Histogram; recorded: Recorded[] } => {
  const recorded: Recorded[] = [];
  const histogram = {
    record: (value: number, attributes: Record<string, unknown>) => recorded.push({ value, attributes }),
  };
  return { histogram: histogram as unknown as Histogram, recorded };
};

describe('operation metrics', () => {
  it('records an operation by its id and cache outcome, never by path, and skips what is no operation', async () => {
    const { histogram, recorded } = recorder();
    const app = Fastify();
    app.decorateRequest('cacheResult', null as never);
    registerOperationMetrics(app, histogram);
    app.get('/v1/pools/:chain', { config: { operationId: 'getPool' } }, async (request, reply) => {
      request.cacheResult = (request.query as { cache?: 'hit' | 'miss' | '304' }).cache as never;
      return reply.send({});
    });
    app.get('/livez', async () => ({ ok: true }));
    await app.inject('/v1/pools/base?cache=hit');
    await app.inject('/v1/pools/ethereum?cache=miss');
    await app.inject('/v1/pools/solana?cache=304');
    await app.inject('/v1/pools/arc');
    await app.inject('/livez');
    await app.inject('/nowhere');
    expect(recorded.map((entry) => entry.attributes)).toEqual([
      { operation: 'getPool', cache: 'hit' },
      { operation: 'getPool', cache: 'miss' },
      { operation: 'getPool', cache: 'revalidated' },
      { operation: 'getPool', cache: 'none' },
    ]);
    expect(recorded.every((entry) => entry.value >= 0)).toBe(true);
  });
});
