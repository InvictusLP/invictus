import type { ConsoleMaintainer } from '@invictus/db';
import { logSecurityEvent } from '@invictus/observability';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createOneShot } from './one-shot.ts';
import type { SignInStore } from './sign-in.ts';

export type StepUpDeps = {
  readonly origin: string;
  readonly now: () => Date;
  readonly store: Pick<SignInStore, 'findPasskey' | 'advanceSignCount'> & {
    readonly listPasskeyIds: (maintainerId: string) => Promise<Buffer[]>;
    readonly audit: (entry: { maintainerId: string; action: string; subject: string; ip: string }) => Promise<void>;
  };
};

/** Five minutes: the freshness of the assertion a change needs, and the life of its grant. */
const FRESH_MS = 300_000;
const action = z.string().regex(/^[a-z][a-z0-9_.-]{1,63}$/);
const ask = z.object({ action }).strict();
const answer = z
  .object({ challengeId: z.string().min(1).max(64), response: z.object({ id: z.string().min(1).max(1024) }).loose() })
  .strict();

const refuse = (reply: FastifyReply, status: 400 | 403, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

export type StepUpGate = {
  readonly require: (action: string) => (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
};

/**
 * Step-up: before a change a maintainer proves presence again with a passkey, for that action. The assertion's
 * challenge is bound to the session and the action; the answer is a grant good once, for that action, for five
 * minutes. `require(action)` is the check every change route runs first. Returns it.
 */
export function registerStepUp(app: FastifyInstance, deps: StepUpDeps): StepUpGate {
  const { origin, store, now } = deps;
  const rpID = new URL(origin).hostname;
  const challenges = createOneShot<{ challenge: string; bound: string; maintainerId: string }>(now, FRESH_MS);
  const grants = createOneShot<string>(now, FRESH_MS);
  const maintainerOf = (request: FastifyRequest) => request.maintainer as ConsoleMaintainer;

  app.post('/step-up/options', async (request, reply) => {
    const body = ask.safeParse(request.body);
    if (!body.success) return refuse(reply, 400, 'Bad request');
    const who = maintainerOf(request);
    const ids = await store.listPasskeyIds(who.id);
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      allowCredentials: ids.map((id) => ({ id: id.toString('base64url') })),
    });
    const bound = `${who.sessionId}:${body.data.action}`;
    return { challengeId: challenges.put({ challenge: options.challenge, bound, maintainerId: who.id }), options };
  });

  app.post('/step-up/verify', async (request, reply) => {
    const body = answer.safeParse(request.body);
    if (!body.success) return refuse(reply, 400, 'Bad request');
    const who = maintainerOf(request);
    const held = challenges.take(body.data.challengeId);
    const owner = held ? await store.findPasskey(Buffer.from(body.data.response.id, 'base64url')) : null;
    // The passkey must be the signed-in maintainer's own, and the challenge the one asked for in this session.
    if (
      !held ||
      !owner ||
      owner.maintainerId !== who.id ||
      held.maintainerId !== who.id ||
      !held.bound.startsWith(`${who.sessionId}:`)
    ) {
      logSecurityEvent(request.log, 'step_up', { outcome: 'refused', reason: 'not_asked', method: 'passkey' });
      return refuse(reply, 403, 'Forbidden');
    }
    try {
      const result = await verifyAuthenticationResponse({
        response: body.data.response as never,
        expectedChallenge: held.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: body.data.response.id,
          publicKey: new Uint8Array(owner.publicKey),
          counter: Number(owner.signCount),
        },
      });
      if (
        !result.verified ||
        !(await store.advanceSignCount(owner.passkeyId, BigInt(result.authenticationInfo.newCounter)))
      )
        throw new Error('refused');
    } catch {
      logSecurityEvent(request.log, 'step_up', { outcome: 'refused', reason: 'bad_assertion', method: 'passkey' });
      return refuse(reply, 403, 'Forbidden');
    }
    const actionName = held.bound.slice(who.sessionId.length + 1);
    await store.audit({ maintainerId: who.id, action: 'step_up', subject: actionName, ip: request.ip });
    return { grant: grants.put(held.bound), expiresInMs: FRESH_MS };
  });

  /** A route's first check: the request carries a grant for this action from this session, unused. */
  const require = (needed: string) => async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers['x-step-up'];
    const bound = typeof header === 'string' ? grants.take(header) : undefined;
    if (bound !== `${maintainerOf(request).sessionId}:${needed}`) {
      logSecurityEvent(request.log, 'step_up', { outcome: 'refused', reason: 'step_up_missing', method: 'passkey' });
      return refuse(reply, 403, 'A fresh passkey assertion is required');
    }
  };
  return { require };
}
