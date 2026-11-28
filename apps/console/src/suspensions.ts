import type { SuspensionRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };

/** What the suspensions module needs from the database; the role is checked there and the audit record written there. */
export type SuspensionsStore = {
  readonly list: (query: {
    open: boolean;
    limit: number;
    after: { openedAt: Date; id: string } | null;
  }) => Promise<SuspensionRow[]>;
  readonly decide: (
    actor: Actor,
    change: { id: string; decision: 'lifted' | 'upheld'; reason: string },
  ) => Promise<void>;
};

const query = z
  .object({
    open: z.enum(['true', 'false']).default('true'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(120).optional(),
  })
  .strict();
const target = z.object({ id: z.uuid() }).strict();
const body = z.object({ decision: z.enum(['lifted', 'upheld']), reason: z.string().trim().min(3).max(500) }).strict();

const encode = (row: SuspensionRow) => Buffer.from(`${row.openedAt.toISOString()}|${row.id}`).toString('base64url');
const decode = (cursor: string): { openedAt: Date; id: string } | null => {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const openedAt = new Date(at ?? '');
  return Number.isNaN(openedAt.getTime()) || !z.uuid().safeParse(id).success ? null : { openedAt, id: id as string };
};

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * Suspended accounts: the worker opens one on a screening hit and the api refuses sign-in until a maintainer lifts it.
 * Upholding is for an operator, lifting for an admin (checked in the database); a decision is made once, behind a
 * step-up, with a reason that lands in the audit log.
 */
export function registerSuspensions(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: SuspensionsStore },
): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest): Actor => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/suspensions', async (request, reply) => {
    const parsed = query.safeParse(request.query);
    const after = parsed.success && parsed.data.cursor ? decode(parsed.data.cursor) : null;
    if (!parsed.success || (parsed.data.cursor && !after)) return problem(reply, 400, 'Bad request');
    const rows = await store.list({ open: parsed.data.open === 'true', limit: parsed.data.limit + 1, after });
    const page = rows.slice(0, parsed.data.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        principalId: row.principalId,
        reason: row.reason,
        openedAt: row.openedAt.toISOString(),
        decision: row.decision,
        decidedAt: row.decidedAt?.toISOString() ?? null,
      })),
      nextCursor: rows.length > page.length && last ? encode(last) : null,
    };
  });

  app.post('/suspensions/:id/decide', { preHandler: gate.require('suspension.decide') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    const change = body.safeParse(request.body);
    if (!params.success || !change.success) return problem(reply, 400, 'Bad request');
    try {
      await store.decide(actorOf(request), { id: params.data.id, ...change.data });
      return reply.code(204).send();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
      if (code === 'not_found') return problem(reply, 404, 'No such suspension');
      if (code === 'decided') return problem(reply, 409, 'That suspension is already decided');
      throw error;
    }
  });
}
