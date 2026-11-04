import type { ContractOperation, OperationById, OperationId } from '@invictus/contracts';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { Services } from '../services.ts';
import { parseInput } from './input.ts';
import { sendProblem } from './problem.ts';

/** What a handler reaches besides its input. */
export type Ctx = { readonly services: Services; readonly log: FastifyBaseLogger };

type Request<Id extends OperationId> = OperationById<Id>['request'];
type Answer<Id extends OperationId> = OperationById<Id>['response'];

/** The parsed path, query and body of an operation, as its registry entry declares them. */
type Input<Id extends OperationId> = {
  [K in keyof Request<Id>]: Request<Id>[K] extends z.ZodType ? z.output<Request<Id>[K]> : never;
};
type Output<Id extends OperationId> =
  Answer<Id> extends { schema: infer S extends z.ZodType } ? z.output<S> : undefined;

export type Bound<Id extends OperationId> = {
  readonly id: Id;
  readonly run: (ctx: Ctx, input: Input<Id>) => Promise<Output<Id>>;
};

/** Binds a handler to an operation id; the registry entry types its input and its answer. */
export const handler = <const Id extends OperationId>(id: Id, run: Bound<Id>['run']): Bound<Id> => ({ id, run });

/** A bound handler with its operation erased, as the route table holds it. */
export type Erased = { readonly run: (ctx: Ctx, input: never) => Promise<unknown> };

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The registry entry a route serves. */
    operationId?: string;
  }
  interface FastifyRequest {
    /** Set by the input step before a handler runs. */
    input: unknown;
  }
}

/** `/v1/pools/{chain}` is `/v1/pools/:chain` in Fastify. */
const fastifyUrl = (path: string): string => path.replace(/\{(\w+)\}/g, ':$1');

/** Registers one registry entry as a route: its method, path and success status. `bound` absent answers 501. */
export function bind(app: FastifyInstance, operation: ContractOperation, bound: Erased | undefined, ctx: Ctx): void {
  const { status } = operation.response;
  app.route({
    method: operation.method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: fastifyUrl(operation.path),
    config: { operationId: operation.operationId },
    preHandler: async (request) => {
      if (bound) request.input = parseInput(operation, request);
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
      const output = await bound.run(ctx, request.input as never);
      return reply.code(status).send(output);
    },
  });
}
