import { randomBytes } from 'node:crypto';
import type { ConsoleRole, MaintainerRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sha256 } from './session.ts';
import type { StepUpGate } from './step-up.ts';

/** What the maintainers module needs from the database; each call checks the role and writes its audit record. */
export type MaintainersStore = {
  readonly list: () => Promise<MaintainerRow[]>;
  readonly invite: (
    actor: { actorId: string; ip: string },
    invite: { login: string; name: string; role: ConsoleRole; tokenHash: Buffer; expiresAt: Date },
  ) => Promise<string>;
  readonly changeRole: (actor: { actorId: string; ip: string }, targetId: string, role: ConsoleRole) => Promise<void>;
  readonly remove: (actor: { actorId: string; ip: string }, targetId: string, now: Date) => Promise<void>;
};

const INVITE_DAYS = 7;
const role = z.enum(['viewer', 'operator', 'admin']);
const invite = z
  .object({
    login: z
      .email()
      .max(254)
      .transform((value) => value.toLowerCase()),
    name: z.string().trim().min(1).max(64),
    role,
  })
  .strict();
const target = z.object({ id: z.uuid() }).strict();
const changeBody = z.object({ role }).strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/** The refusal a store call raised, as the answer to give; anything else is rethrown. */
const refused = (reply: FastifyReply, error: unknown) => {
  const code = (error as { code?: string }).code;
  if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
  if (code === 'exists') return problem(reply, 409, 'That maintainer is already listed');
  if (code === 'not_found') return problem(reply, 404, 'No such maintainer');
  if (code === 'last_admin') return problem(reply, 409, 'The last admin cannot be changed or removed');
  throw error;
};

/** Maintainers and their roles: list, invite, change a role, offboard. Every change is behind a step-up. */
export function registerMaintainers(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: MaintainersStore; readonly now: () => Date },
): void {
  const { store, now } = deps;
  const actorOf = (request: FastifyRequest) => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/maintainers', async () => ({
    items: (await store.list()).map(({ id, name, login, role: held, passkeys, sessions, removedAt }) => ({
      id,
      name,
      login,
      role: held,
      passkeys,
      sessions,
      removedAt: removedAt?.toISOString() ?? null,
    })),
  }));

  app.post('/maintainers', { preHandler: gate.require('maintainer.invite') }, async (request, reply) => {
    const body = invite.safeParse(request.body);
    if (!body.success) return problem(reply, 400, 'Bad request');
    // The code is shown once; only its hash is stored.
    const code = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now().getTime() + INVITE_DAYS * 86_400_000);
    try {
      const id = await store.invite(actorOf(request), { ...body.data, tokenHash: sha256(code), expiresAt });
      return reply.code(201).send({ id, code, expiresAt: expiresAt.toISOString() });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post('/maintainers/:id/role', { preHandler: gate.require('maintainer.role') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    const body = changeBody.safeParse(request.body);
    if (!params.success || !body.success) return problem(reply, 400, 'Bad request');
    try {
      await store.changeRole(actorOf(request), params.data.id, body.data.role);
      return reply.code(204).send();
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post('/maintainers/:id/remove', { preHandler: gate.require('maintainer.remove') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    if (!params.success) return problem(reply, 400, 'Bad request');
    try {
      await store.remove(actorOf(request), params.data.id, now());
      return reply.code(204).send();
    } catch (error) {
      return refused(reply, error);
    }
  });
}
