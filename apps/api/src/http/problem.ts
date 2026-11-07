import type { problemSchema } from '@invictus/contracts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { z } from 'zod';

export type Problem = z.infer<typeof problemSchema>;
type Extra = Partial<Pick<Problem, 'detail' | 'retryAfterSeconds' | 'errors'>> & {
  webPath?: string;
  /** What `wallet_busy` names: the operation that holds the wallet, the wallet and the chain. */
  operationId?: string;
  wallet?: string;
  chain?: string;
};

/** What a handler or a hook throws to refuse; the error handler turns it into a problem. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Extra;

  constructor(status: number, code: string, title: string, extra: Extra = {}) {
    super(title);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Answers with an RFC 9457 problem. `instance` names the trace; nothing else of the request or the cause leaks. */
export function sendProblem(
  reply: FastifyReply,
  problem: Omit<Problem, 'type' | 'instance'> & { type?: string; webPath?: string },
): FastifyReply {
  if (problem.retryAfterSeconds !== undefined) reply.header('retry-after', String(problem.retryAfterSeconds));
  return reply
    .code(problem.status)
    .header('cache-control', 'no-store')
    .type('application/problem+json')
    .send({ type: 'about:blank', ...problem, instance: `urn:trace:${reply.request.id}` });
}

/** The code and title of the refusals Fastify raises itself (body too large, bad JSON, unsupported type). */
const FRAMEWORK: Readonly<Record<number, readonly [code: string, title: string]>> = {
  400: ['invalid_request', 'Invalid request'],
  404: ['not_found', 'Not found'],
  413: ['payload_too_large', 'Payload too large'],
  414: ['uri_too_long', 'URI too long'],
  415: ['unsupported_media_type', 'Unsupported media type'],
};

/** One error handler for every route: an `AppError` as thrown, a framework 4xx by its status, anything else as 500. */
export function registerProblems(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) =>
    sendProblem(reply, { status: 404, code: 'not_found', title: 'Not found' }),
  );
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return sendProblem(reply, { status: error.status, code: error.code, title: error.message, ...error.extra });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      const [code, title] = FRAMEWORK[status] ?? ['refused', 'Request refused'];
      return sendProblem(reply, { status, code, title });
    }
    request.log.error({ err: error }, 'unhandled error');
    return sendProblem(reply, { status: 500, code: 'internal_error', title: 'Internal error' });
  });
}
