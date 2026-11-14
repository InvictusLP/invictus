import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { logSecurityEvent } from '@invictus/observability';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createOneShot } from './one-shot.ts';
import { SESSION_COOKIE, sha256 } from './session.ts';
import type { AccessSettings } from './settings.ts';

/** What sign-in needs from the database; `main.ts` binds it to `@invictus/db`. */
export type SignInStore = {
  /** True when the code (by hash) is an unused, unexpired invitation of this maintainer. */
  readonly invitation: (codeHash: Buffer, maintainerId: string, now: Date) => Promise<boolean>;
  /** Marks the maintainer's invitations used, once a first passkey is stored. */
  readonly acceptInvitations: (maintainerId: string, now: Date) => Promise<void>;
  readonly maintainer: (login: string) => Promise<{ id: string; name: string; passkeys: number } | null>;
  readonly addPasskey: (key: {
    maintainerId: string;
    credentialId: Buffer;
    publicKey: Buffer;
    signCount: bigint;
  }) => Promise<boolean>;
  readonly findPasskey: (credentialId: Buffer) => Promise<{
    passkeyId: string;
    maintainerId: string;
    name: string;
    role: string;
    publicKey: Buffer;
    signCount: bigint;
  } | null>;
  readonly advanceSignCount: (passkeyId: string, count: bigint) => Promise<boolean>;
  readonly openSession: (session: {
    maintainerId: string;
    tokenHash: Buffer;
    deviceHash: Buffer;
    now: Date;
    ip: string;
    method: string;
  }) => Promise<string>;
};

export type SignInDeps = {
  readonly origin: string;
  /** The code that lets the first maintainer enrol a first passkey; absent turns enrolment off. */
  readonly enrolmentCode: string | undefined;
  readonly store: SignInStore;
  readonly settings: () => AccessSettings;
  readonly now: () => Date;
  readonly log: FastifyBaseLogger;
};

const digest = (text: string) => createHash('sha256').update(text).digest();
const response = z.object({ id: z.string().min(1).max(1024) }).loose();
const enrolOptions = z.object({ login: z.email().max(254), code: z.string().min(1).max(256) }).strict();
const answer = z.object({ challengeId: z.string().min(1).max(64), response }).strict();

const refuse = (reply: FastifyReply, status: 400 | 403, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/** The passkey ceremonies: enrolling the first passkey of a listed maintainer, and signing in with one. */
export function registerSignIn(app: FastifyInstance, deps: SignInDeps): void {
  const { origin, store, now } = deps;
  const rpID = new URL(origin).hostname;
  const held = createOneShot<{ challenge: string; kind: 'enrol' | 'sign-in'; maintainerId: string | null }>(now);
  const challenges = {
    put: (challenge: string, kind: 'enrol' | 'sign-in', maintainerId: string | null) =>
      held.put({ challenge, kind, maintainerId }),
    take: (id: string, kind: 'enrol' | 'sign-in') => {
      const entry = held.take(id);
      return entry?.kind === kind ? entry : undefined;
    },
  };

  const start = async (request: FastifyRequest, reply: FastifyReply, maintainerId: string, method: string) => {
    const token = randomBytes(32).toString('base64url');
    await store.openSession({
      maintainerId,
      tokenHash: sha256(token),
      deviceHash: sha256(request.headers['user-agent'] ?? ''),
      now: now(),
      ip: request.ip,
      method,
    });
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
      maxAge: Math.floor(deps.settings().sessionAbsoluteMs / 1000),
    });
  };

  // Enrolment is open only to a listed maintainer with no passkey yet, who holds the enrolment code.
  app.post('/auth/enrol/options', async (request, reply) => {
    const body = enrolOptions.safeParse(request.body);
    if (!body.success) return refuse(reply, 400, 'Bad request');
    const maintainer = await store.maintainer(body.data.login.toLowerCase());
    const code = deps.enrolmentCode;
    const configured = code !== undefined && timingSafeEqual(digest(code), digest(body.data.code));
    // The first maintainer's code is configured; every later maintainer's is an invitation.
    const codeOk =
      configured || (maintainer ? await store.invitation(sha256(body.data.code), maintainer.id, now()) : false);
    if (!maintainer || maintainer.passkeys > 0 || !codeOk) {
      logSecurityEvent(request.log, 'sign_in', { outcome: 'refused', reason: 'enrolment_refused', method: 'passkey' });
      return refuse(reply, 403, 'Forbidden');
    }
    const options = await generateRegistrationOptions({
      rpName: 'Invictus console',
      rpID,
      userName: body.data.login.toLowerCase(),
      userID: new TextEncoder().encode(maintainer.id),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return { challengeId: challenges.put(options.challenge, 'enrol', maintainer.id), options };
  });

  app.post('/auth/enrol/verify', async (request, reply) => {
    const body = answer.safeParse(request.body);
    if (!body.success) return refuse(reply, 400, 'Bad request');
    const held = challenges.take(body.data.challengeId, 'enrol');
    if (!held?.maintainerId) return refuse(reply, 403, 'Forbidden');
    try {
      const result = await verifyRegistrationResponse({
        response: body.data.response as never,
        expectedChallenge: held.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
      if (!result.verified) throw new Error('not verified');
      const { credential } = result.registrationInfo;
      const stored = await store.addPasskey({
        maintainerId: held.maintainerId,
        credentialId: Buffer.from(credential.id, 'base64url'),
        publicKey: Buffer.from(credential.publicKey),
        signCount: BigInt(credential.counter),
      });
      if (!stored) throw new Error('credential already stored');
      await store.acceptInvitations(held.maintainerId, now());
      await start(request, reply, held.maintainerId, 'passkey_enrol');
      return reply.code(204).send();
    } catch {
      logSecurityEvent(request.log, 'sign_in', { outcome: 'refused', reason: 'enrolment_failed', method: 'passkey' });
      return refuse(reply, 403, 'Forbidden');
    }
  });

  // Sign-in names no one: the passkey says who signs in, so the options never tell whether a login exists.
  app.post('/auth/sign-in/options', async () => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    return { challengeId: challenges.put(options.challenge, 'sign-in', null), options };
  });

  app.post('/auth/sign-in/verify', async (request, reply) => {
    const body = answer.safeParse(request.body);
    if (!body.success) return refuse(reply, 400, 'Bad request');
    const held = challenges.take(body.data.challengeId, 'sign-in');
    const owner = held ? await store.findPasskey(Buffer.from(body.data.response.id, 'base64url')) : null;
    if (!held || !owner) {
      logSecurityEvent(request.log, 'sign_in', { outcome: 'refused', reason: 'unknown_passkey', method: 'passkey' });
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
      // A counter that did not rise is a replay or a cloned authenticator.
      if (
        !result.verified ||
        !(await store.advanceSignCount(owner.passkeyId, BigInt(result.authenticationInfo.newCounter)))
      )
        throw new Error('refused');
    } catch {
      logSecurityEvent(request.log, 'sign_in', { outcome: 'refused', reason: 'bad_assertion', method: 'passkey' });
      return refuse(reply, 403, 'Forbidden');
    }
    await start(request, reply, owner.maintainerId, 'passkey');
    return { name: owner.name, role: owner.role };
  });
}
