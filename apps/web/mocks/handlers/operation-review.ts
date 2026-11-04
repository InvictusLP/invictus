// What the mock API says before anything is signed (C-1): the review of an operation, built, decoded and simulated by a
// real backend and only described here, and the plan to sign it by once the user confirmed. Pure: the same operation
// and time give the same review and plan. Nothing here is a transaction anyone could send.
import type { Operation, OperationReview, SigningPlan } from '@invictus/contracts';
import type { ChainSlug } from '@invictus/core';
import { chainIdOf, createRatio, formatRatio, multiplyRatios, parseRatio } from '@invictus/core';
import {
  address,
  appendTransactionMessageInstruction,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { GAS_USD } from '../data/zap-quote.ts';

type OperationStep = Operation['steps'][number]['step'];

/** A review is confirmed within this many seconds, or built again. */
const REVIEW_SECONDS = 20;
/** About 8 s on Solana from the blockhash taken at confirm, 20 s elsewhere (B2). */
const SIGN_SECONDS = { solana: 8, evm: 20 } as const;

/** The one transaction of an operation sent at once, by its kind. */
const ONE_STEP: Record<Operation['kind'], OperationStep> = {
  zap: 'mint',
  'create-position': 'mint',
  add: 'mint',
  remove: 'withdraw',
  close: 'withdraw',
  'claim-fees': 'collect',
  rebalance: 'mint',
  swap: 'swap',
  'limit-order': 'order',
  'cancel-order': 'order',
  'create-pool': 'mint',
  send: 'transfer',
  transfer: 'transfer',
  distribute: 'transfer',
  consolidate: 'transfer',
  bridge: 'transfer',
  revoke: 'revoke',
};

/** What the user is asked to acknowledge, by kind: each must be ticked before confirm. */
const ACKNOWLEDGE: Partial<Record<Operation['kind'], { id: string; text: string }>> = {
  'limit-order': {
    id: 'order-rests',
    text: 'The order rests on the book until the price reaches it, and holds what it pays until then.',
  },
  send: { id: 'outside-address', text: 'This sends to an address outside your account; it cannot be undone.' },
};

const hex = (text: string, length: number) => {
  let seed = [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 2_147_483_647, 11);
  return Array.from({ length }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return '0123456789abcdef'[seed % 16];
  }).join('');
};
const exact = (value: string, now: number) => ({ status: 'exact' as const, value, observedAt: Math.floor(now) });
const none = { status: 'unavailable' as const, reason: 'not-applicable' };

export type Reviewed = {
  id: string;
  kind: Operation['kind'];
  chain: ChainSlug;
  /** The wallet's address on its chain: what `from` must be. */
  address: string;
  slippage: string | null;
  steps: readonly OperationStep[];
};

/** The contract that a mock transaction calls: a router on EVM, a program on Solana. */
const targetOf = (operation: Reviewed) =>
  operation.chain === 'solana'
    ? 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
    : `0x${hex(`${operation.chain}/router`, 40)}`;

/** The gas of every mock EVM step; the review's most it may pay is this gas at this fee. */
const EVM_GAS = { gas: '210000', maxFeePerGas: '30000000000', maxPriorityFeePerGas: '1000000000' } as const;

/** The review the user confirms once: decoded calls, bounds and fees; display only, nothing in it is signed. */
export const reviewOf = (operation: Reviewed, now: number): OperationReview => {
  const solana = operation.chain === 'solana';
  const steps = operation.steps.length > 0 ? operation.steps : [ONE_STEP[operation.kind]];
  const acknowledgement = ACKNOWLEDGE[operation.kind];
  const gasUsd = GAS_USD[operation.chain];
  return {
    hash: hex(`${operation.id}/review`, 64),
    builtAt: Math.floor(now),
    expiresAt: Math.floor(now) + REVIEW_SECONDS,
    signer: 'embedded',
    private: solana,
    // An outside send of an embedded wallet asks a step-up first.
    stepUpRequired: operation.kind === 'send',
    mfaRequired: false,
    walletBusy: null,
    transactions: steps.map((step, index) => ({
      index,
      step,
      chain: operation.chain,
      signingPayload: solana
        ? {
            format: 'solana-message',
            message: btoa(String.fromCharCode(...solanaTxOf(operation, targetOf(operation), 0).messageBytes)),
          }
        : {
            format: 'evm-call',
            to: targetOf(operation),
            data: '0x',
            value: '0',
            maxNetworkFee: String(BigInt(EVM_GAS.gas) * BigInt(EVM_GAS.maxFeePerGas)),
          },
      decoded: [{ label: step, token: null, units: null, to: targetOf(operation) }],
    })),
    pays: [],
    receives: [],
    minimum: [],
    approvals: [],
    bounds: {
      slippagePercent: operation.slippage === null || operation.slippage === 'auto' ? '0.5' : operation.slippage,
      priceImpactPercent: exact('0.12', now),
      maxLossPercent: '1',
    },
    fees: {
      networkUsd:
        gasUsd === undefined
          ? none
          : exact(
              formatRatio(
                multiplyRatios(parseRatio(String(gasUsd)), createRatio(BigInt(steps.length), 1n)),
                4,
                'toward-zero',
              ),
              now,
            ),
      platformFeeUsd: exact('0', now),
      swapFeeUsd: exact('0', now),
      rentUsd: solana ? exact('0.002', now) : none,
      tipUsd: solana ? exact('0.0005', now) : none,
      discountUsd: exact('0', now),
    },
    blocks: [],
    acknowledgements: acknowledgement ? [acknowledgement] : [],
    warnings: [],
    dustNote: null,
  };
};

/**
 * An unsigned Solana transaction from the wallet that calls only the reviewed program, so the terminal can check it
 * against the review as it would a real one. It carries no instruction data and no accounts: nothing it could move.
 */
const solanaTxOf = (operation: Reviewed, program: string, lastValidBlockHeight: number) =>
  compileTransaction(
    pipe(
      createTransactionMessage({ version: 0 }),
      (message) => setTransactionMessageFeePayer(address(operation.address), message),
      (message) =>
        setTransactionMessageLifetimeUsingBlockhash(
          {
            blockhash: blockhash('11111111111111111111111111111111'),
            lastValidBlockHeight: BigInt(lastValidBlockHeight),
          },
          message,
        ),
      (message) =>
        appendTransactionMessageInstruction({ programAddress: address(program), data: new Uint8Array() }, message),
    ),
  );

/** What to sign by when, one item per transaction of the review, each sent after the one before it (B1). */
export const planOf = (operation: Reviewed, review: OperationReview, now: number): Omit<SigningPlan, 'operation'> => {
  const solana = operation.chain === 'solana';
  const signBy = Math.floor(now) + (solana ? SIGN_SECONDS.solana : SIGN_SECONDS.evm);
  const chainId = Number(chainIdOf(operation.chain).split(':')[1]);
  const toSign = review.transactions.map(({ index, step, chain, decoded }) => {
    const base = { index, step, chain, from: operation.address, signBy, sendAfter: index === 0 ? null : index - 1 };
    if (solana)
      return {
        ...base,
        format: 'solana-tx' as const,
        solanaTx: {
          transaction: getBase64EncodedWireTransaction(
            solanaTxOf(operation, decoded[0]?.to ?? targetOf(operation), 300_000_000 + index),
          ),
          lastValidBlockHeight: 300_000_000 + index,
        },
        unsignedHash: null,
      };
    return {
      ...base,
      format: 'evm-tx' as const,
      evmTx: {
        chainId,
        type: 2 as const,
        nonce: index,
        to: decoded[0]?.to ?? targetOf(operation),
        data: '0x',
        value: '0',
        ...EVM_GAS,
      },
      unsignedHash: hex(`${operation.id}/${index}`, 64),
    };
  });
  return { toSign, signBy };
};
