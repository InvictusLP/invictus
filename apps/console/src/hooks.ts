import type { HookReview, HookRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

/** What the hook review needs from the database; the role is checked there and the audit record written there. */
export type HooksStore = {
  readonly list: (review: HookReview | null, limit: number) => Promise<HookRow[]>;
  readonly review: (
    actor: { actorId: string; ip: string },
    change: { hookId: number; review: 'allowed' | 'blocked'; reason: string },
  ) => Promise<void>;
};

const LIST_LIMIT = 200;
const query = z.object({ review: z.enum(['unchecked', 'allowed', 'blocked']).optional() }).strict();
const target = z.object({ id: z.coerce.number().int().min(1) }).strict();
const body = z.object({ review: z.enum(['allowed', 'blocked']), reason: z.string().trim().min(3).max(500) }).strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The review of hooked pools: a hook is excluded until a maintainer allows it, so the list leads with the unchecked
 * ones. Blocking is for an operator, allowing for an admin (checked in the database); both need a step-up and a reason.
 */
export function registerHooks(app: FastifyInstance, gate: StepUpGate, deps: { readonly store: HooksStore }): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest) => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/hooks', async (request, reply) => {
    const filter = query.safeParse(request.query);
    if (!filter.success) return problem(reply, 400, 'Bad request');
    const rows = await store.list(filter.data.review ?? null, LIST_LIMIT);
    return {
      items: rows.map((row) => ({
        id: row.id,
        deployment: row.deployment,
        chainNo: row.chainNo,
        address: `0x${row.address}`,
        permissions: row.permissions,
        returnsDelta: row.returnsDelta,
        review: row.review,
        note: row.note,
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
      })),
    };
  });

  app.post('/hooks/:id/review', { preHandler: gate.require('hook.review') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    const change = body.safeParse(request.body);
    if (!params.success || !change.success) return problem(reply, 400, 'Bad request');
    try {
      await store.review(actorOf(request), { hookId: params.data.id, ...change.data });
      return reply.code(204).send();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
      if (code === 'not_found') return problem(reply, 404, 'No such hook');
      throw error;
    }
  });
}
