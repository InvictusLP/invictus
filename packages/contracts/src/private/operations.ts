// An operation in two phases (C-1): `POST /v1/operations` builds, decodes, validates and simulates it and answers its
// review, which nothing signs; `POST /v1/operations/{id}/confirm` is the user's one confirmation and answers what to
// sign by when (`toSign`, `signBy`). Steps are sent one after another after that one confirmation (B1); a Solana
// blockhash and EVM nonces are taken at confirm (B2). Signed bytes go to `/transactions/{index}`, a stuck step is
// sped up or cancelled through `/attempts`, and a wallet held by an operation in flight answers 409 `wallet_busy`.
import { z } from 'zod';
import {
  caip2,
  decimal,
  nextCursor,
  percent,
  poolIdentitySchema,
  positionId,
  publicId,
  SPEEDS,
  signedUnits,
  slippage,
  subjectSchema,
  tokenAmountSchema,
  tokenRefSchema,
  units,
  unixSeconds,
  usd,
  walletRef,
} from '../common.ts';
import { problemSchema } from '../errors.ts';
import { DEPOSIT_FUNDS, ZAP_STRATEGIES } from '../public/quotes.ts';
import { APPROVAL_VIAS } from './wallets.ts';

/** One kind per thing a user confirms. Claims of rewards are `POST /v1/me/rewards/claims`; a key export is a step-up. */
export const OPERATION_KINDS = [
  'zap',
  'create-position',
  'add',
  'remove',
  'close',
  'claim-fees',
  'rebalance',
  'swap',
  'limit-order',
  'cancel-order',
  'create-pool',
  'send',
  'transfer',
  'distribute',
  'consolidate',
  'bridge',
  'revoke',
] as const;

/**
 * `review` until confirmed; `expired` and `abandoned` end a review that was never signed. After signing, the status
 * follows the chain's signals only (ADR-0113): `confirmed` returns to `pending` on a reorg.
 */
export const OPERATION_STATUSES = [
  'review',
  'expired',
  'abandoned',
  'submitted',
  'pending',
  'confirmed',
  'finalized',
  'failed',
  'dropped',
] as const;
export const FINAL_STATUSES = ['expired', 'abandoned', 'finalized', 'failed', 'dropped'] as const;
export const OPERATION_STEPS = [
  'approve',
  'wrap',
  'swap',
  'mint',
  'withdraw',
  'collect',
  'order',
  'fee',
  'transfer',
  'revoke',
] as const;
export const STEP_STATUSES = ['waiting', 'signed', 'pending', 'done', 'failed'] as const;
export const EXIT_ASSETS = ['auto', 'native', 'stable', 'both'] as const;
const STEP_LIMIT = 16;

const index = /* @__PURE__ */ z
  .number()
  .int()
  .min(0)
  .max(STEP_LIMIT - 1);
const speed = /* @__PURE__ */ z.enum(SPEEDS);
const strategy = /* @__PURE__ */ z.enum(ZAP_STRATEGIES);
const weights = /* @__PURE__ */ z
  .string()
  .max(4200)
  .regex(/^\d{1,2}(,\d{1,2})*$/);
const quoteId = /* @__PURE__ */ z.string().max(64).nullable().optional();
const range = /* @__PURE__ */ z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('full') }),
  z.object({ mode: z.literal('custom'), low: decimal, high: decimal }),
]);
/** A token by its address on the operation's chain, or `native`. */
const tokenKey = /* @__PURE__ */ z.string().min(1).max(64);
const positionIds = /* @__PURE__ */ z.array(positionId).min(1).max(100);
const hex = /* @__PURE__ */ z
  .string()
  .max(262_144)
  .regex(/^0x[0-9a-f]*$/);

/** What the user asks for, per kind (GAP-021). Token amounts are base units (D-1); the summary is the server's. */
export const operationRequestSchema = /* @__PURE__ */ z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('zap'),
    pool: poolIdentitySchema,
    wallet: walletRef,
    quoteId,
    amountBase: units,
    amountQuote: units,
    fund: z.enum(DEPOSIT_FUNDS),
    balance: z.boolean(),
    range,
    strategy,
    weights: weights.optional(),
    slippage,
    speed,
  }),
  z.object({
    kind: z.literal('create-position'),
    pool: poolIdentitySchema,
    wallet: walletRef,
    quoteId,
    amountBase: units,
    amountQuote: units,
    range,
    strategy,
    weights: weights.optional(),
    slippage,
    speed,
  }),
  z.object({
    kind: z.literal('add'),
    positionId,
    amountBase: units,
    amountQuote: units,
    fund: z.enum(DEPOSIT_FUNDS),
    balance: z.boolean(),
    slippage,
    speed,
  }),
  z.object({
    kind: z.literal('remove'),
    positionId,
    percent: decimal,
    exitAsset: z.enum(EXIT_ASSETS),
    slippage,
    speed,
  }),
  z.object({ kind: z.literal('close'), positionIds, exitAsset: z.enum(EXIT_ASSETS), slippage, speed }),
  z.object({
    kind: z.literal('claim-fees'),
    target: z.union([z.object({ positionIds }), z.object({ scope: z.literal('all') })]),
    speed,
  }),
  z.object({
    kind: z.literal('rebalance'),
    positionId,
    range: z.object({ low: decimal, high: decimal }),
    strategy,
    weights: weights.optional(),
    slippage,
    speed,
  }),
  z.object({
    kind: z.literal('swap'),
    pool: poolIdentitySchema,
    wallet: walletRef,
    quoteId,
    sell: z.enum(['base', 'quote']),
    pay: tokenKey.nullable().optional(),
    receive: tokenKey.nullable().optional(),
    amount: units,
    slippage,
    speed,
  }),
  z.object({
    kind: z.literal('limit-order'),
    pool: poolIdentitySchema,
    wallet: walletRef,
    side: z.enum(['buy', 'sell']),
    amount: units,
    /** The server stores a price; `inputBasis` is the label of what the user typed (GAP-028). */
    target: z.object({ basis: z.literal('price'), atUsd: decimal }),
    inputBasis: z.enum(['price', 'market-cap']),
    expiresAt: unixSeconds.nullable(),
  }),
  z.object({ kind: z.literal('cancel-order'), operationId: publicId }),
  z.object({
    kind: z.literal('create-pool'),
    pool: z.object({
      chain: caip2,
      protocol: z.string().min(1).max(32),
      variant: z.string().min(1).max(32),
      deployment: z.string().min(1).max(64),
    }),
    wallet: walletRef,
    base: tokenKey,
    quote: tokenKey,
    fee: z.object({
      feePercent: decimal.optional(),
      spacing: z.number().int().positive().optional(),
      binStep: z.number().int().positive().optional(),
    }),
    startPriceUsd: decimal,
    hook: z.string().max(64).nullable(),
    amountBase: units,
    amountQuote: units,
  }),
  /** Embedded wallets only, after a step-up (F GAP-034). */
  z.object({
    kind: z.literal('send'),
    wallet: walletRef,
    chain: caip2,
    token: tokenKey,
    amount: units,
    to: z.string().min(1).max(100),
  }),
  z.object({
    kind: z.literal('transfer'),
    fromWallet: walletRef,
    toWallet: walletRef,
    chain: caip2,
    token: tokenKey,
    amount: units,
  }),
  z.object({
    kind: z.literal('distribute'),
    fromWallet: walletRef,
    toWallets: z.array(walletRef).min(1).max(4),
    chain: caip2,
    token: tokenKey,
    amount: units,
  }),
  z.object({
    kind: z.literal('consolidate'),
    wallets: z.array(walletRef).min(1).max(5),
    toWallet: walletRef,
    chain: caip2,
    asset: z.enum(['native', 'stable']),
  }),
  z.object({
    kind: z.literal('bridge'),
    fromChain: caip2,
    toChain: caip2,
    wallet: walletRef,
    toWallet: walletRef,
    token: tokenKey,
    amount: units,
  }),
  z.object({
    kind: z.literal('revoke'),
    wallet: walletRef,
    chain: caip2,
    token: tokenKey,
    spender: z.string().min(1).max(64),
    via: z.enum(APPROVAL_VIAS),
  }),
]);

/** What the user confirms once. Display only: nothing in it is signed (F fix 1). */
export const operationReviewSchema = /* @__PURE__ */ z.object({
  /** The digest of the decoded calls and bounds; confirm echoes it. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  builtAt: unixSeconds,
  /** Past it the server rebuilds; the status stays `review` (F GAP-026). */
  expiresAt: unixSeconds,
  signer: z.enum(['embedded', 'linked']),
  /** False for linked EVM wallets and on Arc and HyperEVM, where no private route exists (ADR-0179). */
  private: z.boolean(),
  stepUpRequired: z.boolean(),
  /** The web asks Privy for MFA before confirming. */
  mfaRequired: z.boolean(),
  walletBusy: z.object({ operationId: publicId }).nullable(),
  transactions: z
    .array(
      z.object({
        index,
        step: z.enum(OPERATION_STEPS),
        chain: caip2,
        decoded: z
          .array(
            z
              .object({
                label: z.string().max(120),
                token: tokenRefSchema.nullable(),
                units: units.nullable(),
                to: z.string().max(64).nullable(),
              })
              .refine((call) => call.units === null || call.token !== null, {
                message: 'a token amount requires its token reference and decimals',
                path: ['token'],
              }),
          )
          .max(12),
      }),
    )
    .min(1)
    .max(STEP_LIMIT),
  pays: z.array(tokenAmountSchema).max(4),
  receives: z.array(tokenAmountSchema).max(4),
  /** The least each token may come to; a mint's amounts come from the swap's minimum (B1). */
  minimum: z.array(tokenAmountSchema).max(4),
  /** Exact approvals only (ADR-0112). */
  approvals: z
    .array(z.object({ token: tokenRefSchema, spender: z.string().max(64), units, via: z.enum(APPROVAL_VIAS) }))
    .max(8),
  bounds: z.object({ slippagePercent: decimal, priceImpactPercent: percent, maxLossPercent: decimal }),
  fees: z.object({
    networkUsd: usd,
    platformFeeUsd: usd,
    swapFeeUsd: usd,
    rentUsd: usd,
    /** The Solana tip, sized by trade. */
    tipUsd: usd,
    discountUsd: usd,
  }),
  /** Non-empty: confirm answers 422 `blocked`, and no setting lifts it (ADR-0110). */
  blocks: z.array(z.object({ code: z.string().max(64), reason: z.string().max(200) })).max(8),
  /** Every one must be acknowledged at confirm. */
  acknowledgements: z.array(z.object({ id: z.string().max(64), text: z.string().max(300) })).max(8),
  warnings: z.array(z.string().max(200)).max(8),
  /** What may stay in the wallet up to the slippage (B1). */
  dustNote: z.string().max(200).nullable(),
});

export const operationSchema = /* @__PURE__ */ z
  .object({
    id: publicId,
    kind: z.enum(OPERATION_KINDS),
    subjects: z.array(subjectSchema).max(8),
    chain: caip2.nullable(),
    wallet: walletRef.nullable(),
    status: z.enum(OPERATION_STATUSES),
    /** Present while the status is `review`. */
    review: operationReviewSchema.nullable(),
    /** The next step whose signed bytes are missing. */
    awaiting: z.object({ index }).nullable(),
    /** The latest attempt of the last step started (GAP-038). */
    txHash: z.string().max(128).nullable(),
    /** Display depth only; null on chains without a confirmed signal (ADR-0113). */
    confirmations: z.number().int().nonnegative().nullable(),
    includedAt: z.string().regex(/^\d+$/).nullable(),
    /** Composed by the server from the decoded review. */
    summary: z.string().min(1).max(200),
    detail: z
      .object({ amounts: z.array(z.object({ token: tokenRefSchema, units: signedUnits })).max(8), valueUsd: usd })
      .nullable(),
    steps: z
      .array(
        z.object({
          index,
          step: z.enum(OPERATION_STEPS),
          status: z.enum(STEP_STATUSES),
          txHash: z.string().max(128).nullable(),
        }),
      )
      .max(STEP_LIMIT),
    /**
     * Limit orders only; `status` stays the placement's lifecycle (GAP-027). The side and the stored price are what the
     * request asked for; `inputBasis` labels what the user typed (GAP-028). Mirrors #60 until the stack is on main.
     */
    order: z
      .object({
        state: z.enum(['resting', 'filled', 'cancelled', 'expired']),
        filledPercent: decimal,
        side: z.enum(['buy', 'sell']),
        atUsd: decimal,
        inputBasis: z.enum(['price', 'market-cap']),
      })
      .nullable(),
    error: z.object({ code: z.string().max(64), message: z.string().max(300) }).nullable(),
    source: z.literal('chain'),
    createdAt: unixSeconds,
    /** When the first signed bytes were stored. */
    submittedAt: unixSeconds.nullable(),
    updatedAt: unixSeconds,
  })
  .refine((operation) => (operation.kind === 'limit-order') === (operation.order !== null), {
    message: 'a limit order has its order, and no other kind has one',
    path: ['order'],
  });

export const confirmRequestSchema = /* @__PURE__ */ z.object({
  reviewHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Every acknowledgement id of the review. */
  acknowledged: z.array(z.string().max(64)).max(8),
  stepUpId: publicId.optional(),
  /** Linked EVM wallets only, from the client's EIP-5792 check. */
  capabilities: z.object({ atomic: z.boolean() }).optional(),
});

const toSignBase = /* @__PURE__ */ z.object({
  index,
  step: z.enum(OPERATION_STEPS),
  chain: caip2,
  from: z.string().max(64),
  /** `min(confirmedAt + 20 s, lastValidBlockHeight − margin)`: about 8 s on Solana (B2). */
  signBy: unixSeconds,
  /** Broadcast only after this index is included: steps go one after another (B1). */
  sendAfter: index.nullable(),
});
const evmAddress = /* @__PURE__ */ z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const unsignedHash = /* @__PURE__ */ z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/);

/** One thing to sign. Embedded wallets get every field fixed by the server; a linked EVM wallet signs and sends. */
export const toSignSchema = /* @__PURE__ */ z.discriminatedUnion('format', [
  toSignBase.extend({
    format: z.literal('evm-tx'),
    evmTx: z
      .object({
        chainId: z.number().int().positive(),
        type: z.literal([0, 2]),
        nonce: z.number().int().nonnegative(),
        to: evmAddress,
        data: hex,
        value: units,
        gas: units,
        maxFeePerGas: units.optional(),
        maxPriorityFeePerGas: units.optional(),
        gasPrice: units.optional(),
      })
      .refine((tx) => tx.type !== 0 || tx.gasPrice !== undefined, {
        message: 'a type 0 transaction requires gasPrice',
        path: ['gasPrice'],
      })
      .refine((tx) => tx.type !== 2 || tx.maxFeePerGas !== undefined, {
        message: 'a type 2 transaction requires maxFeePerGas',
        path: ['maxFeePerGas'],
      })
      .refine((tx) => tx.type !== 2 || tx.maxPriorityFeePerGas !== undefined, {
        message: 'a type 2 transaction requires maxPriorityFeePerGas',
        path: ['maxPriorityFeePerGas'],
      }),
    /** Compared with the hash the API recomputes from the returned bytes. */
    unsignedHash,
  }),
  /** Linked EVM: no gas, fee or nonce; matched on chain, from, to, data and value (H3). */
  toSignBase.extend({
    format: z.literal('evm-request'),
    evmRequest: z.object({ chainId: z.number().int().positive(), to: evmAddress, data: hex, value: units }),
  }),
  /** EIP-712 data; only the Permit2 domain is accepted. */
  toSignBase.extend({
    format: z.literal('evm-typed-data'),
    typedData: z.record(z.string(), z.unknown()),
    unsignedHash,
  }),
  /** The full serialized transaction, what Privy signs, with the blockhash taken at confirm (B2). */
  toSignBase.extend({
    format: z.literal('solana-tx'),
    solanaTx: z.object({
      transaction: z.base64().max(4096),
      lastValidBlockHeight: z.number().int().nonnegative(),
    }),
    unsignedHash: unsignedHash.nullable(),
  }),
]);

export const signingPlanSchema = /* @__PURE__ */ z.object({
  operation: operationSchema,
  toSign: z.array(toSignSchema).min(1).max(STEP_LIMIT),
  /** The earliest `signBy` of the items. */
  signBy: unixSeconds,
});

/** Signed bytes (embedded) or the hash a linked wallet sent. Idempotent by operation, index and bytes hash. */
export const submitTransactionSchema = /* @__PURE__ */ z.union([
  z.strictObject({ bytes: z.string().min(1).max(262_144) }),
  z.strictObject({ txHash: z.string().min(1).max(128) }),
]);

/** A speed-up or cancel of a stuck step: a new attempt with the same nonce (H2). Answered with a one-item plan. */
export const attemptRequestSchema = /* @__PURE__ */ z.object({ action: z.enum(['speed-up', 'cancel']), index });

export const operationListQuerySchema = /* @__PURE__ */ z.object({
  kind: z.enum(OPERATION_KINDS).optional(),
  /** `type:id`, for example `wallet:evm:0xabc` or a pool's path. */
  subject: z
    .string()
    .min(3)
    .max('operation:'.length + 200)
    .regex(/^(pool|position|wallet|token|operation|account):.+$/)
    .optional(),
  status: z.enum(['open', 'final']).optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const operationPageSchema = /* @__PURE__ */ z.object({
  items: z.array(operationSchema).max(100),
  nextCursor,
  asOf: unixSeconds,
});

export const operationPathSchema = /* @__PURE__ */ z.object({ id: publicId });
export const transactionPathSchema = /* @__PURE__ */ z.object({ id: publicId, index: z.coerce.number().pipe(index) });

/** 409 `review_superseded`: the fresh build left the confirmed bounds; here is the new review (ADR-0111). */
export const reviewSupersededProblemSchema = /* @__PURE__ */ problemSchema.extend({
  code: z.literal('review_superseded'),
  review: operationReviewSchema,
});

/** 409 `sign_window_passed`: `signBy` passed; a fresh plan inside the confirmed bounds. */
export const signWindowProblemSchema = /* @__PURE__ */ problemSchema.extend({
  code: z.literal('sign_window_passed'),
  plan: signingPlanSchema,
});

export type OperationKind = (typeof OPERATION_KINDS)[number];
export type OperationStatus = (typeof OPERATION_STATUSES)[number];
export type OperationRequest = z.infer<typeof operationRequestSchema>;
export type OperationReview = z.infer<typeof operationReviewSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type SigningPlan = z.infer<typeof signingPlanSchema>;
export type ToSign = z.infer<typeof toSignSchema>;
export const isFinal = (status: OperationStatus) => (FINAL_STATUSES as readonly string[]).includes(status);
