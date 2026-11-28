import { createHash, randomBytes } from 'node:crypto';
import { verifyStepUpSignature } from '@invictus/wallets';
import type { PrivateClient } from '../../auth/db.ts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { walletKeyOf } from '../../reads/wallet.ts';

/** What an import's step-up is bound to: its Privy wallet, so a proof made for one wallet registers no other. */
export const importDigest = (privyWalletId: string): Buffer =>
  createHash('sha256').update(`import-wallet:${privyWalletId}`).digest();

/** How long a challenge can be answered, and how long its proof can be used once it is: the contract's 60 seconds. */
const WINDOW_SECONDS = 60;

const OPERATION = 'SELECT id, review_hash FROM execution.operations WHERE public_id = $1';
const INSERT = `
INSERT INTO users.step_ups (principal_id, action, operation_id, digest, challenge, expires_at)
VALUES ($1, $2, $3, $4, $5, now() + $6 * interval '1 second')
RETURNING public_id, extract(epoch FROM expires_at)::bigint AS expires`;

/**
 * Starts a step-up: a one-time challenge bound to one action. A send is bound to its operation and to the review the
 * server built for it (an operation that is not the caller's, or has no review yet, is refused). The text names the
 * action, the operation and a random nonce, so the answer to one challenge never serves another.
 */
export const startStepUp = handler('startStepUp', async (_ctx, { body }, call): Promise<Output<'startStepUp'>> => {
  const nonce = randomBytes(16).toString('hex');
  const challenge = [
    'INVICTUS step-up',
    `action: ${body.action}`,
    ...(body.action === 'send' ? [`operation: ${body.operationId}`] : []),
    ...(body.action === 'import-wallet' ? [`wallet: ${body.privyWalletId}`] : []),
    `nonce: ${nonce}`,
  ].join('\n');
  const row = await call.db(call.principal(), async (client) => {
    let operation: { id: string; digest: Buffer } | undefined;
    if (body.action === 'send') {
      const found = (await client.query<{ id: string; review_hash: Buffer | null }>(OPERATION, [body.operationId]))
        .rows[0];
      if (!found?.review_hash) throw new AppError(403, 'step_up_refused', 'This action cannot be stepped up');
      operation = { id: found.id, digest: found.review_hash };
    }
    // An import's proof is bound to its wallet by the digest, which no other challenge of the account shares.
    const digest =
      operation?.digest ??
      (body.action === 'import-wallet'
        ? importDigest(body.privyWalletId ?? '')
        : createHash('sha256').update(challenge).digest());
    return (
      await client.query<{ public_id: string; expires: string }>(INSERT, [
        call.principal(),
        body.action,
        operation?.id ?? null,
        digest,
        challenge,
        WINDOW_SECONDS,
      ])
    ).rows[0];
  });
  if (!row) throw new Error('a step-up insert returned no row');
  return { challengeId: row.public_id, challenge, expiresAt: Number(row.expires) };
});

const CHALLENGE = `
SELECT id, challenge, verified_at IS NOT NULL OR expires_at <= now() AS gone
FROM users.step_ups WHERE public_id = $1 FOR UPDATE`;
// A wallet that signs a step-up is one Privy holds for the account.
const SIGNER = `
SELECT id FROM wallet.wallets
WHERE vm = $1 AND address = $2 AND removed_at IS NULL AND kind IN ('embedded', 'imported')`;
const VERIFY = `
UPDATE users.step_ups SET verified_at = now(), wallet_id = $2 WHERE id = $1
RETURNING extract(epoch FROM verified_at)::bigint AS verified`;

/**
 * Answers a challenge with an embedded wallet's signature of its text, for a proof that can be used once within 60
 * seconds. A challenge that is answered, or past its time, is 410; one that is not the caller's is 404; a wallet that is
 * not one the account holds with Privy, or a signature that is not its own, is 403 and the challenge stays open.
 */
export const finishStepUp = handler(
  'finishStepUp',
  async (_ctx, { path, body }, call): Promise<Output<'finishStepUp'>> => {
    const verified = await call.db(call.principal(), async (client) => {
      const step = (await client.query<{ id: string; challenge: string; gone: boolean }>(CHALLENGE, [path.id])).rows[0];
      if (!step) throw new AppError(404, 'not_found', 'Not found');
      if (step.gone) throw new AppError(410, 'step_up_expired', 'The challenge has expired or was answered');
      const family = body.address.startsWith('0x') ? 'evm' : 'solana';
      const key = walletKeyOf(`${family}:${body.address}`);
      const wallet = key && (await client.query<{ id: string }>(SIGNER, [key.vm, key.address])).rows[0];
      if (!wallet) throw new AppError(403, 'wallet_not_allowed', 'This wallet cannot answer a step-up');
      if (!(await verifyStepUpSignature(family, body.address, step.challenge, body.signature)))
        throw new AppError(403, 'signature_invalid', 'The signature is not the wallet’s');
      return (await client.query<{ verified: string }>(VERIFY, [step.id, wallet.id])).rows[0];
    });
    if (!verified) throw new Error('a step-up update returned no row');
    return { stepUpId: path.id, validUntil: Number(verified.verified) + WINDOW_SECONDS };
  },
);

// A send's proof is bound to its operation and to the review it was started for; any other proof is bound to neither.
const CONSUME = `
UPDATE users.step_ups SET used_at = now()
WHERE public_id = $1 AND action = $2 AND verified_at IS NOT NULL AND used_at IS NULL
  AND verified_at > now() - $3 * interval '1 second'
  AND operation_id IS NOT DISTINCT FROM $4::uuid AND ($4::uuid IS NULL OR digest = $5::bytea)
  AND ($6::bytea IS NULL OR digest = $6::bytea)`;

/** The operation a send is spent on, and the review hash it has now: a review that changed voids the proof. */
export type SpendReview = Readonly<{ operationId: string; reviewHash: Buffer }>;

/**
 * Spends a proof for `action` inside the caller's own transaction: it must be the caller's, answered, unused and within
 * its 60 seconds. A send also names its operation and that operation's current review hash, and the proof must have
 * been started for exactly those. A proof for another action or operation, one for a review that has changed, an
 * unanswered one, a used one and an old one all read the same: 403. The spend is part of the action's own transaction,
 * so an action that fails leaves the proof for the retry.
 */
export async function requireStepUp(
  client: PrivateClient,
  stepUpId: string | undefined,
  action: string,
  review?: SpendReview,
  /** The digest the proof must have been started for, where the action binds it to something (an import's wallet). */
  bound?: Buffer,
): Promise<void> {
  const spent =
    stepUpId &&
    (
      await client.query(CONSUME, [
        stepUpId,
        action,
        WINDOW_SECONDS,
        review?.operationId ?? null,
        review?.reviewHash ?? null,
        bound ?? null,
      ])
    ).rowCount === 1;
  if (!spent) throw new AppError(403, 'step_up_required', 'A step-up is needed for this');
}
