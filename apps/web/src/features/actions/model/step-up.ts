// A step-up: before an action that moves funds out or shows a key, the user signs a one-time challenge
// with an embedded wallet, and the API answers a proof usable once. The web signs only a challenge for the action it
// asked: any other text could be a sign-in to some other site.
import { type StepUpRequest, stepUpChallengeSchema, stepUpGrantSchema } from '@invictus/contracts';
import { post } from '@/api';

/** Why a challenge may not be signed for this request, or null. */
export const challengeProblem = (challenge: string, request: StepUpRequest): string | null => {
  const [head, ...lines] = challenge.split('\n');
  const fields = new Map(
    lines.map((line) => {
      const at = line.indexOf(': ');
      return [at < 0 ? line : line.slice(0, at), at < 0 ? '' : line.slice(at + 2)] as const;
    }),
  );
  if (head !== 'INVICTUS step-up') return 'The step-up challenge is not one of INVICTUS';
  if (fields.get('action') !== request.action) return 'The step-up challenge is for another action';
  if ((fields.get('operation') ?? null) !== (request.operationId ?? null))
    return 'The step-up challenge is for another operation';
  if ((fields.get('wallet') ?? null) !== (request.privyWalletId ?? null))
    return 'The step-up challenge is for another wallet';
  if (!fields.get('nonce')) return 'The step-up challenge has no nonce';
  return lines.every((line) => /^(action|operation|wallet|nonce): \S+$/.test(line)) && fields.size === lines.length
    ? null
    : 'The step-up challenge holds more than INVICTUS asks';
};

/**
 * Steps up for one action with the embedded wallet at `address`: a challenge, checked, signed in the wallet vendor and
 * answered. Answers the proof's id; throws with the reason when any part fails, and nothing is signed then.
 */
export const stepUp = async (
  request: StepUpRequest,
  address: string,
  signChallenge: (address: string, text: string) => Promise<string>,
): Promise<string> => {
  const key = `step-up-${request.action}-${request.operationId ?? 'account'}-${Date.now()}`;
  const challenge = await post('/v1/me/step-up', request, stepUpChallengeSchema, { idempotencyKey: key });
  const problem = challengeProblem(challenge.challenge, request);
  if (problem) throw new Error(problem);
  const signature = await signChallenge(address, challenge.challenge);
  const grant = await post(
    `/v1/me/step-up/${encodeURIComponent(challenge.challengeId)}`,
    { address, signature },
    stepUpGrantSchema,
    { idempotencyKey: `${key}-answer` },
  );
  return grant.stepUpId;
};
