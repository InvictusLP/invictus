import { randomBytes } from 'node:crypto';
import type { AccessRule, InvitationRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sha256 } from './session.ts';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };

/** What the access gate needs from the database; each call checks the role and writes its audit record. */
export type AccessStore = {
  readonly invitations: (limit: number) => Promise<InvitationRow[]>;
  readonly invite: (actor: Actor, invitation: { codeHash: Buffer; expiresAt: Date; reason: string }) => Promise<string>;
  readonly revokeInvitation: (actor: Actor, id: string, reason: string) => Promise<void>;
  readonly rules: (limit: number) => Promise<AccessRule[]>;
  readonly addRule: (
    actor: Actor,
    rule: {
      effect: 'allow' | 'ban';
      subjectKind: 'principal' | 'identity' | 'address';
      subject: string;
      reason: string;
    },
  ) => Promise<string>;
  readonly revokeRule: (actor: Actor, id: string, reason: string) => Promise<void>;
};

const LIST_LIMIT = 200;
const MAX_INVITE_DAYS = 30;
const reason = z.string().trim().min(3).max(500);
const invite = z.object({ days: z.number().int().min(1).max(MAX_INVITE_DAYS).default(7), reason }).strict();
const revoke = z.object({ reason }).strict();
const invitationId = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const ruleId = z.object({ id: z.uuid() }).strict();

// The subject is written as the api's sign-in reads it: a principal id, the vendor's user id as given, and an address
// as its chain writes it (EVM lowercase hex; Solana base58). A rule that is spelled otherwise would never match.
const subject = z.discriminatedUnion('subjectKind', [
  z.object({ subjectKind: z.literal('principal'), subject: z.uuid().transform((value) => value.toLowerCase()) }),
  z.object({ subjectKind: z.literal('identity'), subject: z.string().trim().min(1).max(200) }),
  z.object({
    subjectKind: z.literal('address'),
    subject: z
      .string()
      .trim()
      .regex(/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/)
      .transform((value) => (value.startsWith('0x') ? value.toLowerCase() : value)),
  }),
]);
const rule = z.object({ effect: z.enum(['allow', 'ban']), reason }).and(subject);

const problem = (reply: FastifyReply, status: 400 | 403 | 404, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

const refused = (reply: FastifyReply, error: unknown) => {
  const code = (error as { code?: string }).code;
  if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
  if (code === 'not_found') return problem(reply, 404, 'No such entry in force');
  throw error;
};

/**
 * The access gate the api's sign-in enforces: invitation codes (shown once, stored by hash), and allow and ban rules
 * by principal, vendor identity or address. Every change is behind a step-up, takes a reason and is audited.
 */
export function registerAccess(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: AccessStore; readonly now: () => Date },
): void {
  const { store, now } = deps;
  const actorOf = (request: FastifyRequest): Actor => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });
  const iso = (date: Date | null) => date?.toISOString() ?? null;

  app.get('/access/invitations', async () => ({
    items: (await store.invitations(LIST_LIMIT)).map((row) => ({
      id: row.id,
      expiresAt: iso(row.expiresAt),
      usedAt: iso(row.usedAt),
      revokedAt: iso(row.revokedAt),
    })),
  }));

  app.post('/access/invitations', { preHandler: gate.require('invitation.create') }, async (request, reply) => {
    const body = invite.safeParse(request.body);
    if (!body.success) return problem(reply, 400, 'Bad request');
    // The code is shown once; only its hash is stored.
    const code = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now().getTime() + body.data.days * 86_400_000);
    try {
      const id = await store.invite(actorOf(request), {
        codeHash: sha256(code),
        expiresAt,
        reason: body.data.reason,
      });
      return reply.code(201).send({ id, code, expiresAt: expiresAt.toISOString() });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post(
    '/access/invitations/:id/revoke',
    { preHandler: gate.require('invitation.revoke') },
    async (request, reply) => {
      const params = invitationId.safeParse(request.params);
      const body = revoke.safeParse(request.body);
      if (!params.success || !body.success) return problem(reply, 400, 'Bad request');
      try {
        await store.revokeInvitation(actorOf(request), params.data.id, body.data.reason);
        return reply.code(204).send();
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.get('/access/rules', async () => ({
    items: (await store.rules(LIST_LIMIT)).map((row) => ({
      id: row.id,
      effect: row.effect,
      subjectKind: row.subjectKind,
      subject: row.subject,
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
      revokedAt: iso(row.revokedAt),
    })),
  }));

  app.post('/access/rules', { preHandler: gate.require('access-rule.add') }, async (request, reply) => {
    const body = rule.safeParse(request.body);
    if (!body.success) return problem(reply, 400, 'Bad request');
    try {
      const id = await store.addRule(actorOf(request), body.data);
      return reply.code(201).send({ id });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post('/access/rules/:id/revoke', { preHandler: gate.require('access-rule.revoke') }, async (request, reply) => {
    const params = ruleId.safeParse(request.params);
    const body = revoke.safeParse(request.body);
    if (!params.success || !body.success) return problem(reply, 400, 'Bad request');
    try {
      await store.revokeRule(actorOf(request), params.data.id, body.data.reason);
      return reply.code(204).send();
    } catch (error) {
      return refused(reply, error);
    }
  });
}
