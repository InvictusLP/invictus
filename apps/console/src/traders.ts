import type { TraderRow, TraderStatus } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };

/** What the traders module needs from the database; the role is checked there and the audit record written there. */
export type TradersStore = {
  readonly list: (query: {
    status: TraderStatus | null;
    limit: number;
    after: { listedAt: Date; principalId: string } | null;
  }) => Promise<TraderRow[]>;
  readonly setStatus: (
    actor: Actor,
    change: { principalId: string; status: TraderStatus; reason: string },
  ) => Promise<void>;
};

const STATUS = z.enum(['listed', 'paused', 'delisted']);
const query = z
  .object({
    status: STATUS.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(120).optional(),
  })
  .strict();
const target = z.object({ id: z.uuid() }).strict();
const body = z.object({ status: STATUS, reason: z.string().trim().min(3).max(500) }).strict();

const encode = (row: TraderRow) =>
  Buffer.from(`${row.listedAt.toISOString()}|${row.principalId}`).toString('base64url');
const decode = (cursor: string): { listedAt: Date; principalId: string } | null => {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const listedAt = new Date(at ?? '');
  return Number.isNaN(listedAt.getTime()) || !z.uuid().safeParse(id).success
    ? null
    : { listedAt, principalId: id as string };
};

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * Traders on the social surface: the list, and a change of status (listed, paused, delisted). Taking one out of view is
 * for an operator, showing one again for an admin (checked in the database); each change needs a step-up and a reason.
 */
export function registerTraders(app: FastifyInstance, gate: StepUpGate, deps: { readonly store: TradersStore }): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest): Actor => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/traders', async (request, reply) => {
    const parsed = query.safeParse(request.query);
    const after = parsed.success && parsed.data.cursor ? decode(parsed.data.cursor) : null;
    if (!parsed.success || (parsed.data.cursor && !after)) return problem(reply, 400, 'Bad request');
    const rows = await store.list({ status: parsed.data.status ?? null, limit: parsed.data.limit + 1, after });
    const page = rows.slice(0, parsed.data.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        principalId: row.principalId,
        alias: row.alias,
        status: row.status,
        statusReason: row.statusReason,
        copyable: row.copyable,
        listedAt: row.listedAt.toISOString(),
      })),
      nextCursor: rows.length > page.length && last ? encode(last) : null,
    };
  });

  app.post('/traders/:id/status', { preHandler: gate.require('trader.status') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    const change = body.safeParse(request.body);
    if (!params.success || !change.success) return problem(reply, 400, 'Bad request');
    try {
      await store.setStatus(actorOf(request), { principalId: params.data.id, ...change.data });
      return reply.code(204).send();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
      if (code === 'not_found') return problem(reply, 404, 'No such trader');
      if (code === 'unchanged') return problem(reply, 409, 'The trader already has that status');
      throw error;
    }
  });
}
