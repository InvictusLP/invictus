// `POST /v1/me/step-up` and `/v1/me/step-up/{id}`: a one-time challenge of 60 s bound to an action, answered with a
// signature for a proof usable once, as the API would (ADR-0165). The mock checks no signature: it takes any answer
// from a wallet of the account, but a proof is spent once and only for the action and operation it was made for.
import {
  type StepUpRequest,
  stepUpAnswerSchema,
  stepUpChallengeSchema,
  stepUpGrantSchema,
  stepUpRequestSchema,
} from '@invictus/contracts';
import { WALLETS } from '../data/portfolio.ts';
import { error, type MockResponse } from './pools.ts';

const CHALLENGE_SECONDS = 60;
const challenges = new Map<string, { request: StepUpRequest; expiresAt: number }>();
const grants = new Map<string, { request: StepUpRequest; validUntil: number }>();
let made = 0;

export const startStepUp = (body: unknown, now: number): MockResponse => {
  const parsed = stepUpRequestSchema.safeParse(body);
  if (!parsed.success) return error(400, 'bad_request', 'A step-up names its action, and a send its operation.');
  made += 1;
  const challengeId = `su-${String(made).padStart(8, '0')}`;
  const request = parsed.data;
  const challenge = [
    'INVICTUS step-up',
    `action: ${request.action}`,
    ...(request.operationId ? [`operation: ${request.operationId}`] : []),
    `nonce: ${challengeId}-${now}`,
  ].join('\n');
  challenges.set(challengeId, { request, expiresAt: now + CHALLENGE_SECONDS });
  return {
    status: 200,
    body: stepUpChallengeSchema.parse({ challengeId, challenge, expiresAt: now + CHALLENGE_SECONDS }),
  };
};

export const finishStepUp = (id: string, body: unknown, now: number): MockResponse => {
  const challenge = challenges.get(id);
  if (!challenge) return error(404, 'not_found', 'No step-up of this account has that id.');
  challenges.delete(id);
  if (challenge.expiresAt <= now) return error(410, 'expired', 'The step-up expired; start it again.');
  const parsed = stepUpAnswerSchema.safeParse(body);
  if (!parsed.success) return error(400, 'bad_request', 'An answer is the signing wallet and its signature.');
  if (!WALLETS.some((wallet) => wallet.address.toLowerCase() === parsed.data.address.toLowerCase()))
    return error(403, 'forbidden', 'The challenge must be signed by a wallet of this account.');
  const stepUpId = `${id}-grant`;
  grants.set(stepUpId, { request: challenge.request, validUntil: now + CHALLENGE_SECONDS });
  return { status: 200, body: stepUpGrantSchema.parse({ stepUpId, validUntil: now + CHALLENGE_SECONDS }) };
};

/** Spends a proof for one action, and answers whether it was a valid one for it: unknown, used or expired is not. */
export const spendStepUp = (stepUpId: string | undefined, request: StepUpRequest, now: number): boolean => {
  const grant = stepUpId ? grants.get(stepUpId) : undefined;
  if (!stepUpId || !grant) return false;
  grants.delete(stepUpId);
  return (
    grant.validUntil > now &&
    grant.request.action === request.action &&
    (grant.request.operationId ?? null) === (request.operationId ?? null)
  );
};
