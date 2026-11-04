// The last check before anything is signed: the plan the API answers to a confirmation must be
// the review the user confirmed, step for step, from the operation's own wallet, inside its time. The server decodes
// and simulates; this refuses a plan that does not match what was shown, so nothing else is ever signed. Pure.
import type { Operation, OperationReview, SigningPlan, ToSign } from '@invictus/contracts';
import { chainIdOf, compareRatios, parseRatio } from '@invictus/core';
import {
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
} from '@solana/kit';

const same = (a: string, b: string) => (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The address of a wallet reference (`family:address`), or null. */
const addressOf = (wallet: string | null) => {
  if (!wallet) return null;
  const at = wallet.indexOf(':');
  return at < 0 ? null : wallet.slice(at + 1);
};

/**
 * Whether a transaction the server filled in may pay more gas than the review priced: its gas at its highest fee per
 * gas must be within the reviewed most, and the tip within that fee. No reviewed most cannot be checked: it fails.
 */
const feeProblem = (tx: Extract<ToSign, { format: 'evm-tx' }>['evmTx'], most: string | undefined): boolean => {
  const perGas = tx.type === 2 ? tx.maxFeePerGas : tx.gasPrice;
  if (most === undefined || perGas === undefined) return true;
  if (tx.type === 2 && (tx.maxPriorityFeePerGas === undefined || BigInt(tx.maxPriorityFeePerGas) > BigInt(perGas)))
    return true;
  return BigInt(tx.gas) * BigInt(perGas) > BigInt(most);
};

/** Why one item may not be signed, or null. */
const itemProblem = (item: ToSign, review: OperationReview, from: string, now: number): string | null => {
  const shown = review.transactions.find((transaction) => transaction.index === item.index);
  if (!shown) return `Step ${item.index + 1} was not in the review`;
  if (shown.step !== item.step || shown.chain !== item.chain) return `Step ${item.index + 1} is not the one reviewed`;
  if (!same(item.from, from)) return `Step ${item.index + 1} is from another wallet`;
  if (item.signBy <= now) return 'The time to sign has passed';
  const payload = shown.signingPayload;
  const mismatch = `Step ${item.index + 1} does not match the reviewed transaction data`;
  const targets = shown.decoded.flatMap((call) => (call.to ? [call.to] : []));
  if (item.format === 'evm-tx' || item.format === 'evm-request') {
    const tx = item.format === 'evm-tx' ? item.evmTx : item.evmRequest;
    if (chainIdOf(item.chain) !== `eip155:${tx.chainId}`) return `Step ${item.index + 1} is on another chain`;
    if (!targets.some((target) => same(target, tx.to)))
      return `Step ${item.index + 1} calls a contract the review did not show`;
    if (
      payload?.format !== 'evm-call' ||
      !same(payload.to, tx.to) ||
      payload.data !== tx.data ||
      payload.value !== tx.value
    )
      return mismatch;
    if (item.format === 'evm-tx' && feeProblem(item.evmTx, payload.maxNetworkFee))
      return `Step ${item.index + 1} may pay more network fee than the review showed`;
  }
  if (item.format === 'solana-tx') {
    if (item.chain !== 'solana') return `Step ${item.index + 1} is on another chain`;
    try {
      const bytes = Uint8Array.from(atob(item.solanaTx.transaction), (char) => char.charCodeAt(0));
      const transaction = getTransactionDecoder().decode(bytes);
      const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
      // A version 1 message lays its instructions out apart from their accounts; this check does not read them yet.
      if (message.version === 1) return `Step ${item.index + 1} uses a transaction version that is not checked yet`;
      // A program outside the static accounts cannot be verified here without resolving its lookup table.
      if (
        message.instructions.length === 0 ||
        message.instructions.some(({ programAddressIndex }) => {
          const program = message.staticAccounts[programAddressIndex];
          return !program || !targets.includes(program);
        })
      )
        return `Step ${item.index + 1} calls a program the review did not show`;
      if (payload?.format !== 'solana-message') return mismatch;
      const reviewedBytes = Uint8Array.from(atob(payload.message), (char) => char.charCodeAt(0));
      const reviewed = getCompiledTransactionMessageDecoder().decode(reviewedBytes);
      // Loaded addresses and their roles cannot be checked without the resolved lookup table contents.
      if (
        ('addressTableLookups' in message && message.addressTableLookups?.length) ||
        message.staticAccounts[0] !== from
      )
        return mismatch;
      // B2 selects the recent blockhash at confirm. Every other message byte must be the one reviewed.
      const normalized = getCompiledTransactionMessageEncoder().encode({
        ...message,
        lifetimeToken: reviewed.lifetimeToken,
      });
      if (normalized.length !== reviewedBytes.length || normalized.some((byte, at) => byte !== reviewedBytes[at]))
        return mismatch;
    } catch {
      return `Step ${item.index + 1} could not be checked against the review`;
    }
  }
  if (item.format === 'evm-typed-data') return 'Signing typed data is not supported yet';
  return null;
};

/**
 * Why the plan may not be signed, in words, or null when it is the review the user confirmed: the same operation,
 * one item for each reviewed step and no other, each from the operation's wallet and on the step's chain, calling
 * only what the review decoded, with the reviewed transaction data, and before `signBy`.
 */
export const planProblem = (
  operation: Pick<Operation, 'id' | 'wallet'>,
  review: OperationReview,
  plan: SigningPlan,
  now: number,
): string | null => {
  if (plan.operation.id !== operation.id) return 'The plan is for another operation';
  const from = addressOf(operation.wallet);
  if (from === null) return 'The operation names no wallet to sign with';
  const indexes = plan.toSign.map((item) => item.index);
  if (new Set(indexes).size !== indexes.length) return 'The plan names a step twice';
  if (indexes.length !== review.transactions.length) return 'The plan does not have every reviewed step';
  for (const [position, item] of plan.toSign.entries()) {
    const problem = itemProblem(item, review, from, now);
    if (problem) return problem;
    if (item.index !== position || item.sendAfter !== (position === 0 ? null : position - 1))
      return 'The plan does not follow the reviewed step order';
  }
  return null;
};

/** Why a review cannot be confirmed here as it stands, or null. A setting never lifts any of these. */
export const reviewProblem = (review: OperationReview): string | null => {
  const [block] = review.blocks;
  if (block) return block.reason;
  if (review.walletBusy) return 'Another operation is using this wallet; wait until it ends';
  // Fail closed until the terminal asks for it: the API would refuse the confirmation without it. A step-up is asked at
  // confirm (`stepUp`).
  if (review.mfaRequired) return 'This needs your second factor, which is not available here yet';
  return null;
};

/**
 * Why the user's own gas limit stops a review, or null: the review's network fee must be exact and within it. Off,
 * it stops nothing; a fee that is not exact cannot be checked against it, so it stops the review.
 */
export const limitProblem = (review: OperationReview, maxGasUsd: string): string | null => {
  if (maxGasUsd === 'off') return null;
  const fee = review.fees.networkUsd;
  if (fee.status !== 'exact')
    return 'The network fee is not exact, so your gas limit cannot be checked (Settings, Gas)';
  return compareRatios(parseRatio(fee.value), parseRatio(maxGasUsd)) > 0
    ? `The network fee of $${fee.value} is above your limit of $${maxGasUsd} (Settings, Gas)`
    : null;
};
