import type { ShareRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };

/** What the shares module needs from the database; the role is checked there and the audit record written there. */
export type SharesStore = {
  readonly list: (query: {
    live: boolean;
    limit: number;
    after: { createdAt: Date; id: string } | null;
  }) => Promise<ShareRow[]>;
  readonly revoke: (actor: Actor, change: { publicId: string; reason: string }) => Promise<void>;
};

const query = z
  .object({
    live: z.enum(['true', 'false']).default('true'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(120).optional(),
  })
  .strict();
const target = z.object({ publicId: z.string().min(8).max(64) }).strict();
const body = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

const encode = (row: ShareRow) => Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
const decode = (cursor: string): { createdAt: Date; id: string } | null => {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(at ?? '');
  return Number.isNaN(createdAt.getTime()) || !z.uuid().safeParse(id).success ? null : { createdAt, id: id as string };
};

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The public share links, by kind and age: never the card, the subject or the owner. A link is revoked by its public
 * id behind a step-up, with a reason that lands in the audit log, by an operator or an admin.
 */
export function registerShares(app: FastifyInstance, gate: StepUpGate, deps: { readonly store: SharesStore }): void {
  const { store } = deps;

  app.get('/shares', async (request, reply) => {
    const parsed = query.safeParse(request.query);
    const after = parsed.success && parsed.data.cursor ? decode(parsed.data.cursor) : null;
    if (!parsed.success || (parsed.data.cursor && !after)) return problem(reply, 400, 'Bad request');
    const rows = await store.list({ live: parsed.data.live === 'true', limit: parsed.data.limit + 1, after });
    const page = rows.slice(0, parsed.data.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.publicId,
        kind: row.kind,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
      nextCursor: rows.length > page.length && last ? encode(last) : null,
    };
  });

  app.post(
    '/shares/:publicId/revoke',
    { preHandler: gate.require('share.revoke') },
    async (request: FastifyRequest, reply) => {
      const params = target.safeParse(request.params);
      const change = body.safeParse(request.body);
      if (!params.success || !change.success) return problem(reply, 400, 'Bad request');
      try {
        await store.revoke(
          { actorId: request.maintainer?.id ?? '', ip: request.ip },
          { publicId: params.data.publicId, ...change.data },
        );
        return reply.code(204).send();
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
        if (code === 'not_found') return problem(reply, 404, 'No such share');
        if (code === 'revoked') return problem(reply, 409, 'That share is already revoked');
        throw error;
      }
    },
  );
}
