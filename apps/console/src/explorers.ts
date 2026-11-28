import type { ExplorerRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };
type Change = {
  chainNo: number;
  name: string;
  rank: number;
  txUrl: string;
  addressUrl: string;
  reason: string;
};

/** What the explorer registry needs from the database; the role is checked there and the audit record written there. */
export type ExplorersStore = {
  readonly list: () => Promise<ExplorerRow[]>;
  readonly set: (actor: Actor, change: Change) => Promise<void>;
};

/** An https pattern with the placeholder exactly once, no credentials and no fragment. */
const pattern = (placeholder: '{hash}' | '{address}') =>
  z
    .string()
    .max(300)
    .refine((value) => {
      if (value.split(placeholder).length !== 2) return false;
      try {
        const url = new URL(value.replace(placeholder, 'x'));
        return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hash === '';
      } catch {
        return false;
      }
    }, `an https URL with ${placeholder} once`);

const body = z
  .object({
    chainNo: z.number().int().min(1),
    name: z.string().trim().min(1).max(40),
    rank: z.number().int().min(0).max(100),
    txUrl: pattern('{hash}'),
    addressUrl: pattern('{address}'),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The block explorers a link can open, per chain. Setting one is for an admin behind a step-up with a reason; a new
 * or changed pattern is unchecked (`checkedAt` null) and stays unused until it is checked.
 */
export function registerExplorers(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: ExplorersStore },
): void {
  const { store } = deps;

  app.get('/explorers', async () => ({
    items: (await store.list()).map((row) => ({
      chain: row.chain,
      chainNo: row.chainNo,
      name: row.name,
      rank: row.rank,
      txUrl: row.txUrl,
      addressUrl: row.addressUrl,
      checkedAt: row.checkedAt?.toISOString() ?? null,
    })),
  }));

  app.put('/explorers', { preHandler: gate.require('explorer.set') }, async (request: FastifyRequest, reply) => {
    const change = body.safeParse(request.body);
    if (!change.success) return problem(reply, 400, 'Bad request');
    try {
      await store.set({ actorId: request.maintainer?.id ?? '', ip: request.ip }, change.data);
      return reply.code(204).send();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
      if (code === 'no_such_chain') return problem(reply, 404, 'No such chain');
      throw error;
    }
  });
}
