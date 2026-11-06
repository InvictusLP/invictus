import type { ContractOperation, OperationById, OperationId } from '@invictus/contracts';
import type { Clock } from '@invictus/observability';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { ResponseCache } from '../cache/store.ts';
import type { Attention } from '../live/attention.ts';
import type { Services } from '../services.ts';
import type { ApiSettings } from '../settings.ts';
import { type CachePolicy, serveCached } from './cache.ts';
import type { CallerIdentity } from './gate.ts';
import { type Idempotency, readIdempotency } from './idempotency.ts';
import { parseInput } from './input.ts';
import { parseOutput } from './output.ts';
import { sendProblem } from './problem.ts';

/** What every request shares. */
export type Shared = {
  readonly services: Services;
  readonly log: FastifyBaseLogger;
  readonly settings: () => ApiSettings;
  readonly clock: Clock;
  readonly attention: Attention;
};

/** What a handler reaches: the shared parts and who is calling. */
export type Ctx = Shared & { readonly caller: CallerIdentity };

type Request<Id extends OperationId> = OperationById<Id>['request'];
type Answer<Id extends OperationId> = OperationById<Id>['response'];

/** The parsed path, query and body of an operation, as its registry entry declares them. */
type Input<Id extends OperationId> = {
  [K in keyof Request<Id>]: Request<Id>[K] extends z.ZodType ? z.output<Request<Id>[K]> : never;
};
export type Output<Id extends OperationId> =
  Answer<Id> extends { schema: infer S extends z.ZodType } ? z.output<S> : undefined;

export type Bound<Id extends OperationId> = {
  readonly id: Id;
  readonly run: (ctx: Ctx, input: Input<Id>) => Promise<Output<Id>>;
  /** Only a public GET has one; its answer is then built once per version and served as bytes. */
  readonly cache?: CachePolicy<Ctx, Input<Id>>;
};

/** Binds a handler to an operation id; the registry entry types its input and its answer. */
export const handler = <const Id extends OperationId>(
  id: Id,
  run: Bound<Id>['run'],
  cache?: Bound<Id>['cache'],
): Bound<Id> => ({ id, run, ...(cache && { cache }) });

/** A bound handler with its operation erased, as the route table holds it. */
export type Erased = {
  readonly run: (ctx: Ctx, input: never) => Promise<unknown>;
  readonly cache?: CachePolicy<Ctx, never>;
};

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The registry entry a route serves. */
    operationId?: string;
  }
  interface FastifyRequest {
    /** Set by the input step before a handler runs. */
    input: unknown;
    /** Set on an idempotent write: its key and the hash of its body. */
    idempotency?: Idempotency;
    /** How a cacheable answer was served; absent when it was not cacheable. */
    cacheResult?: 'hit' | 'miss' | '304';
  }
}

/** `/v1/pools/{chain}` is `/v1/pools/:chain` in Fastify. */
const fastifyUrl = (path: string): string => path.replace(/\{(\w+)\}/g, ':$1');

/** Registers one registry entry as a route: its method, path and success status. `bound` absent answers 501. */
export function bind(
  app: FastifyInstance,
  operation: ContractOperation,
  bound: Erased | undefined,
  shared: Shared,
  cache: ResponseCache,
): void {
  const { status } = operation.response;
  const policy = operation.method === 'get' && operation.auth === 'none' ? bound?.cache : undefined;
  app.route({
    method: operation.method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: fastifyUrl(operation.path),
    config: { operationId: operation.operationId },
    preHandler: async (request) => {
      // A write is held to its input rules before the answer to a missing handler, so a request that breaks them is
      // refused the same way whether or not its handler exists yet.
      if (!bound && operation.method === 'get') return;
      request.input = parseInput(operation, request);
      if (operation.idempotent) request.idempotency = readIdempotency(request);
    },
    handler: async (request: FastifyRequest, reply) => {
      if (!bound) {
        return sendProblem(reply, {
          status: 501,
          title: 'Not implemented',
          code: 'not_implemented',
          detail: `${operation.operationId} is not served yet.`,
        });
      }
      const input = request.input as never;
      const ctx: Ctx = { ...shared, caller: request.caller };
      if (policy) {
        return serveCached(cache, request, reply, {
          operationId: operation.operationId,
          input,
          version: await policy.version(ctx, input),
          maxAgeSeconds: policy.maxAgeSeconds,
          staleWhileRevalidateSeconds: policy.staleWhileRevalidateSeconds,
          build: async () => Buffer.from(JSON.stringify(parseOutput(operation, await bound.run(ctx, input)))),
        });
      }
      const output = parseOutput(operation, await bound.run(ctx, input));
      return reply.code(status).header('cache-control', 'no-store').send(output);
    },
  });
}
