import { TOKEN_LISTS, type TokenListEntry, type TokenListName } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };
type Change = { list: TokenListName; tokenId: number; reason: string };

/** What the token lists need from the database; the role is checked there and the audit record written there. */
export type TokenListsStore = {
  readonly list: (list: TokenListName, limit: number) => Promise<TokenListEntry[]>;
  readonly add: (actor: Actor, change: Change) => Promise<void>;
  readonly remove: (actor: Actor, change: Change) => Promise<void>;
};

const LIST_LIMIT = 500;
const target = z.object({ list: z.enum(TOKEN_LISTS) }).strict();
const body = z.object({ tokenId: z.number().int().min(1), reason: z.string().trim().min(3).max(500) }).strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

const refused = (reply: FastifyReply, error: unknown) => {
  const code = (error as { code?: string }).code;
  if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
  if (code === 'no_such_token') return problem(reply, 404, 'No such token');
  if (code === 'not_listed') return problem(reply, 404, 'That token is not on the list');
  throw error;
};

/**
 * The lists of tokens a maintainer curates (`verified`). Adding is for an admin, taking off for an operator, each
 * behind a step-up with a reason. A reader serves a change from the next refresh of its own.
 */
export function registerTokenLists(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: TokenListsStore },
): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest): Actor => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/token-lists/:list', async (request, reply) => {
    const params = target.safeParse(request.params);
    if (!params.success) return problem(reply, 404, 'No such list');
    const rows = await store.list(params.data.list, LIST_LIMIT);
    return {
      items: rows.map((row) => ({
        tokenId: row.tokenId,
        chainNo: row.chainNo,
        address: row.address === null ? null : `0x${row.address}`,
        symbol: row.symbol,
        name: row.name,
        addedAt: row.addedAt.toISOString(),
      })),
    };
  });

  for (const [verb, action] of [
    ['add', 'token-list.add'],
    ['remove', 'token-list.remove'],
  ] as const) {
    app.post(`/token-lists/:list/${verb}`, { preHandler: gate.require(action) }, async (request, reply) => {
      const params = target.safeParse(request.params);
      const change = body.safeParse(request.body);
      if (!params.success || !change.success) return problem(reply, 400, 'Bad request');
      try {
        await store[verb](actorOf(request), { list: params.data.list, ...change.data });
        return reply.code(204).send();
      } catch (error) {
        return refused(reply, error);
      }
    });
  }
}
