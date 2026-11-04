import type { problemSchema } from '@invictus/contracts';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';

export type Problem = z.infer<typeof problemSchema>;

/** Answers with an RFC 9457 problem; the body never says more than `title` and `detail`. */
export function sendProblem(reply: FastifyReply, problem: Omit<Problem, 'type'> & { type?: string }): FastifyReply {
  return reply
    .code(problem.status)
    .header('cache-control', 'no-store')
    .type('application/problem+json')
    .send({ type: 'about:blank', ...problem });
}
