// An operation in two phases (C-1): `POST /v1/operations` builds, decodes, validates and simulates it and answers its
// review, which nothing signs; `POST /v1/operations/{id}/confirm` is the user's one confirmation and answers what to
// sign by when (`toSign`, `signBy`). Steps are sent one after another after that one confirmation (B1); a Solana
// blockhash and EVM nonces are taken at confirm (B2). Signed bytes go to `/transactions/{index}`, a stuck step is
// sped up or cancelled through `/attempts`, and a wallet held by an operation in flight answers 409 `wallet_busy`.
import { compareRatios, parseRatio } from '@invictus/core';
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
  .max(STEP_LIMIT - 1)
  .meta({ description: "The step's place in the operation, from 0." });
const speed = /* @__PURE__ */ z
  .enum(SPEEDS)
  .meta({ description: 'How much is paid for the transactions to be included sooner.' });
const strategy = /* @__PURE__ */ z
  .enum(ZAP_STRATEGIES)
  .meta({ description: 'How a bin pool deposit spreads over its bins; a pool on ticks ignores it.' });
const weights = /* @__PURE__ */ z
  .string()
  .max(4200)
  .regex(/^\d{1,2}(,\d{1,2})*$/)
  .meta({
    description: 'The share of each bin from the lowest up, 0 to 99, comma-separated; required by strategy=custom.',
  });
const quoteId = /* @__PURE__ */ z
  .string()
  .max(64)
  .nullable()
  .optional()
  .meta({ description: 'The quote the user saw, when there was one; the server builds afresh either way.' });
const low = /* @__PURE__ */ decimal.meta({
  description: 'The lower price of the range: one base token in the quote token.',
});
const high = /* @__PURE__ */ decimal.meta({
  description: 'The upper price of the range: one base token in the quote token.',
});
const range = /* @__PURE__ */ z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('full').meta({ description: 'Every price.' }) }),
    z.object({ mode: z.literal('custom').meta({ description: 'From low to high.' }), low, high }),
  ])
  .meta({ description: 'The price range of the position.' });
/** A token by its address on the operation's chain, or `native`. */
const tokenKey = /* @__PURE__ */ z
  .string()
  .min(1)
  .max(64)
  .meta({ description: "A token by its address on the operation's chain, or `native`." });
const positionIds = /* @__PURE__ */ z
  .array(positionId)
  .min(1)
  .max(100)
  .meta({ description: 'The positions the operation acts on.' });
const hex = /* @__PURE__ */ z
  .string()
  .max(262_144)
  .regex(/^0x[0-9a-f]*$/)
  .meta({ description: 'Bytes as lowercase hex with 0x.' });

/** What the user asks for, per kind (GAP-021). Token amounts are base units (D-1); the summary is the server's. */
export const operationRequestSchema = /* @__PURE__ */ z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('zap').meta({ description: 'Deposit into a pool, swapping to the mix it needs.' }),
      pool: poolIdentitySchema,
      wallet: walletRef,
      quoteId,
      amountBase: units,
      amountQuote: units,
      fund: z.enum(DEPOSIT_FUNDS).meta({
        description:
          "What the deposit is paid with: the two tokens, or all of it from the chain's native or stable coin.",
      }),
      balance: z.boolean().meta({ description: 'Swap to the mix of tokens the pool needs before adding.' }),
      range,
      strategy,
      weights: weights.optional(),
      slippage,
      speed,
    }),
    z.object({
      kind: z.literal('create-position').meta({ description: 'Open a position with both tokens.' }),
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
      kind: z.literal('add').meta({ description: 'Add liquidity to a position.' }),
      positionId,
      amountBase: units,
      amountQuote: units,
      fund: z.enum(DEPOSIT_FUNDS).meta({
        description:
          "What the deposit is paid with: the two tokens, or all of it from the chain's native or stable coin.",
      }),
      balance: z.boolean().meta({ description: 'Swap to the mix of tokens the pool needs before adding.' }),
      slippage,
      speed,
    }),
    z.object({
      kind: z.literal('remove').meta({ description: "Take part of a position's liquidity out." }),
      positionId,
      percent: decimal.meta({ description: "How much of the position's liquidity to take out, in percent." }),
      exitAsset: z.enum(EXIT_ASSETS).meta({ description: 'What the liquidity taken out is paid in.' }),
      slippage,
      speed,
    }),
    z.object({
      kind: z.literal('close').meta({ description: 'Close positions: take all liquidity and fees out.' }),
      positionIds,
      exitAsset: z.enum(EXIT_ASSETS).meta({ description: 'What the liquidity taken out is paid in.' }),
      slippage,
      speed,
    }),
    z.object({
      kind: z.literal('claim-fees').meta({ description: 'Collect the unclaimed fees of positions.' }),
      target: z
        .union([
          z.object({ positionIds }),
          z.object({ scope: z.literal('all').meta({ description: 'Every position of the account.' }) }),
        ])
        .meta({ description: 'The positions to collect from, or all of them.' }),
      exitAsset: z.enum(EXIT_ASSETS).meta({ description: 'What the fees collected are paid in.' }),
      speed,
    }),
    z.object({
      kind: z.literal('rebalance').meta({ description: 'Move a position to a new range.' }),
      positionId,
      range: z
        .object({
          lowPercent: decimal.meta({
            description:
              'The lower edge, in percent from the pool price: -5 is 5% below; must exceed -100 and be less than highPercent.',
          }),
          highPercent: decimal.meta({
            description:
              'The upper edge, in percent from the pool price: 5 is 5% above; must be greater than lowPercent.',
          }),
        })
        .refine(
          ({ lowPercent, highPercent }) => {
            if (!decimal.safeParse(lowPercent).success || !decimal.safeParse(highPercent).success) return false;
            try {
              const low = parseRatio(lowPercent);
              const high = parseRatio(highPercent);
              return compareRatios(low, parseRatio('-100')) > 0 && compareRatios(low, high) < 0;
            } catch {
              return false;
            }
          },
          { message: 'the lower edge is above -100% and below the upper edge' },
        )
        .meta({
          description:
            'The new range around the pool price the server builds at, so a price that moves before confirm moves the range with it. ' +
            'lowPercent must exceed -100 and be less than highPercent.',
        }),
      strategy,
      weights: weights.optional(),
      slippage,
      speed,
    }),
    z.object({
      kind: z.literal('swap').meta({ description: "Swap one token for another through the pool's market." }),
      pool: poolIdentitySchema,
      wallet: walletRef,
      quoteId,
      sell: z.enum(['base', 'quote']).meta({ description: "Which of the pool's tokens is sold." }),
      pay: tokenKey.nullable().optional().meta({
        description: 'The token paid, by address or `native`; with receive, any two tokens make the swap.',
      }),
      receive: tokenKey.nullable().optional().meta({ description: 'The token received, by address or `native`.' }),
      acknowledgedUnverified: z
        .array(tokenKey)
        .max(2)
        .optional()
        .meta({
          description:
            'The addresses of the tokens off the verified registry the user confirmed swapping. A swap of such a ' +
            'token that does not name it here is refused; a token whose security is `danger` or unread is refused ' +
            'even so.',
        }),
      amount: units,
      slippage,
      speed,
    }),
    z.object({
      kind: z.literal('limit-order').meta({ description: 'Place a resting order on chain.' }),
      pool: poolIdentitySchema,
      wallet: walletRef,
      side: z.enum(['buy', 'sell']).meta({ description: "Buy or sell the pool's base token." }),
      amount: units,
      /** The server stores a price; `inputBasis` is the label of what the user typed (GAP-028). */
      target: z
        .object({
          basis: z.literal('price').meta({ description: 'The order is stored as a price.' }),
          atUsd: decimal.meta({ description: "The base token's price the order fills at, in US dollars." }),
        })
        .meta({ description: 'Where the order fills, stored as a price.' }),
      inputBasis: z
        .enum(['price', 'market-cap'])
        .meta({ description: 'What the user typed the target as; the server stores a price either way.' }),
      expiresAt: unixSeconds
        .nullable()
        .meta({ description: 'When the order expires, in Unix seconds; null for never.' }),
    }),
    z.object({
      kind: z.literal('cancel-order').meta({ description: 'Cancel a limit order.' }),
      operationId: publicId.meta({ description: 'The limit-order operation to cancel.' }),
    }),
    z.object({
      kind: z.literal('create-pool').meta({ description: 'Create a pool and seed its first liquidity.' }),
      pool: z
        .object({
          chain: caip2,
          protocol: z.string().min(1).max(32).meta({ description: 'The protocol, for example uniswap.' }),
          variant: z
            .string()
            .min(1)
            .max(32)
            .meta({ description: 'The protocol version or pool type, for example v3.' }),
          deployment: z.string().min(1).max(64).optional().meta({
            description: "The deployment of the variant on the chain; left out, the protocol's canonical one there.",
          }),
        })
        .meta({ description: 'Where the pool is created.' }),
      wallet: walletRef,
      base: tokenKey.meta({ description: "The pool's base token." }),
      quote: tokenKey.meta({ description: "The pool's quote token." }),
      fee: z
        .object({
          feePercent: decimal.optional().meta({ description: 'The swap fee in percent.' }),
          spacing: z
            .number()
            .int()
            .positive()
            .optional()
            .meta({ description: 'The tick spacing, on a pool with ticks.' }),
          binStep: z.number().int().positive().optional().meta({ description: 'The bin step, on a pool with bins.' }),
        })
        .meta({ description: "The new pool's fee and price grid, as its protocol takes them." }),
      startPrice: decimal.meta({
        description: 'The starting price: one base token in the quote token, the unit the pool is initialized in.',
      }),
      hook: z.string().max(64).nullable().meta({ description: 'The hook contract of the pool; null for none.' }),
      amountBase: units,
      amountQuote: units,
    }),
    /** Embedded wallets only, after a step-up (F GAP-034). */
    z.object({
      kind: z
        .literal('send')
        .meta({ description: 'Send a token to an outside address; embedded wallets only, after a step-up.' }),
      wallet: walletRef,
      chain: caip2,
      token: tokenKey,
      amount: units,
      to: z.string().min(1).max(100).meta({ description: 'The outside address to send to.' }),
    }),
    z.object({
      kind: z.literal('transfer').meta({ description: 'Move a token between two wallets of the account.' }),
      fromWallet: walletRef.meta({ description: 'The wallet of the account the token leaves.' }),
      toWallet: walletRef.meta({ description: 'The wallet of the account the token arrives in.' }),
      chain: caip2,
      token: tokenKey,
      amount: units,
    }),
    z.object({
      kind: z.literal('distribute').meta({ description: 'Split a token from one wallet to several of the account.' }),
      fromWallet: walletRef.meta({ description: 'The wallet of the account the token leaves.' }),
      toWallets: z.array(walletRef).min(1).max(4).meta({ description: 'The wallets of the account to split to.' }),
      chain: caip2,
      token: tokenKey,
      amount: units.meta({
        description: 'What each wallet receives, in base units; the total is this times the wallets.',
      }),
    }),
    z.object({
      kind: z
        .literal('consolidate')
        .meta({ description: 'Gather the native or stable coin of several wallets into one.' }),
      wallets: z.array(walletRef).min(1).max(5).meta({ description: 'The wallets of the account to gather from.' }),
      toWallet: walletRef.meta({ description: 'The wallet of the account the token arrives in.' }),
      chain: caip2,
      asset: z.enum(['native', 'stable']).meta({ description: 'Gather the native coin or the stable coin.' }),
    }),
    z.object({
      kind: z.literal('bridge').meta({ description: 'Move a token to another chain.' }),
      fromChain: caip2.meta({ description: 'The chain the token leaves.' }),
      toChain: caip2.meta({ description: 'The chain the token arrives on.' }),
      wallet: walletRef,
      toWallet: walletRef.meta({ description: 'The wallet of the account the token arrives in.' }),
      token: tokenKey,
      amount: units,
    }),
    z.object({
      kind: z.literal('revoke').meta({ description: 'Revoke what a spender may take from the wallet.' }),
      wallet: walletRef,
      chain: caip2,
      token: tokenKey,
      spender: z.string().min(1).max(64).meta({ description: 'The address whose approval is revoked.' }),
      via: z.enum(APPROVAL_VIAS).meta({ description: 'The kind of approval revoked.' }),
    }),
  ])
  .meta({
    description:
      "What the user asks for, per kind. Token amounts are base units; the summary of the review is the server's.",
  });

/** What the user confirms once. Display only: nothing in it is signed (F fix 1). */
export const operationReviewSchema = /* @__PURE__ */ z
  .object({
    /** The digest of the decoded calls and bounds; confirm echoes it. */
    hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .meta({ description: 'The digest of the decoded calls and bounds; confirm echoes it.' }),
    builtAt: unixSeconds.meta({ description: 'When the review was built, in Unix seconds.' }),
    /** Past it the server rebuilds; the status stays `review` (F GAP-026). */
    expiresAt: unixSeconds.meta({
      description:
        'When the review expires, in Unix seconds; past it the server rebuilds and the status stays `review`.',
    }),
    signer: z
      .enum(['embedded', 'linked'])
      .meta({ description: "Who signs: an embedded wallet through Privy, or the user's linked wallet." }),
    /** False for linked EVM wallets and on Arc and HyperEVM, where no private route exists (ADR-0179). */
    private: z
      .boolean()
      .meta({ description: 'False for linked EVM wallets and on Arc and HyperEVM, where no private route exists.' }),
    stepUpRequired: z.boolean().meta({ description: 'True when confirm needs a step-up proof.' }),
    /** The web asks Privy for MFA before confirming. */
    mfaRequired: z.boolean().meta({ description: 'The web asks Privy for MFA before confirming.' }),
    walletBusy: z
      .object({ operationId: publicId })
      .nullable()
      .meta({ description: 'The operation that holds the wallet now; null when it is free.' }),
    transactions: z
      .array(
        z.object({
          index,
          step: z.enum(OPERATION_STEPS),
          chain: caip2,
          signingPayload: z
            .discriminatedUnion('format', [
              z.object({
                format: z.literal('evm-call'),
                to: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
                data: hex,
                value: units,
                maxNetworkFee: units.optional().meta({
                  description:
                    'The most this step may pay the network, in base units of the native coin: gas times the fee ' +
                    'per gas. The reviewed network fee is priced from it. Required to sign a transaction the server ' +
                    'fills in; a wallet that sets its own gas shows its fee itself.',
                }),
              }),
              z.object({ format: z.literal('solana-message'), message: z.base64().min(1).max(4096) }),
            ])
            .optional()
            .meta({
              description:
                'Transaction data decoded and simulated for this review, covered by its hash. Required to sign; ' +
                'absent on older reviews. EVM binds to, data, value and the most it may pay; chain and wallet are checked separately. ' +
                'Solana binds the full compiled message, including accounts, roles and instruction data; only its ' +
                'recent blockhash may change at confirm. Address lookup tables require resolved account verification.',
            }),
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
    pays: z.array(tokenAmountSchema).max(4).meta({ description: 'What the wallet pays.' }),
    receives: z.array(tokenAmountSchema).max(4).meta({ description: 'What the wallet receives, as built.' }),
    /** The least each token may come to; a mint's amounts come from the swap's minimum (B1). */
    minimum: z
      .array(tokenAmountSchema)
      .max(4)
      .meta({ description: "The least each token may come to; a mint's amounts come from the swap's minimum." }),
    /** Exact approvals only (ADR-0112). */
    approvals: z
      .array(z.object({ token: tokenRefSchema, spender: z.string().max(64), units, via: z.enum(APPROVAL_VIAS) }))
      .max(8)
      .meta({ description: 'Exact approvals only.' }),
    bounds: z
      .object({ slippagePercent: decimal, priceImpactPercent: percent, maxLossPercent: decimal })
      .meta({ description: 'The bounds confirm holds the rebuild to; outside them it answers review_superseded.' }),
    fees: z.object({
      networkUsd: usd,
      platformFeeUsd: usd,
      swapFeeUsd: usd,
      rentUsd: usd,
      /** The Solana tip, sized by trade. */
      tipUsd: usd.meta({ description: 'The Solana tip, sized by trade.' }),
      discountUsd: usd,
    }),
    /** Non-empty: confirm answers 422 `blocked`, and no setting lifts it (ADR-0110). */
    blocks: z
      .array(z.object({ code: z.string().max(64), reason: z.string().max(200) }))
      .max(8)
      .meta({ description: 'Non-empty: confirm answers 422 `blocked`, and no setting lifts it.' }),
    /** Every one must be acknowledged at confirm. */
    acknowledgements: z
      .array(z.object({ id: z.string().max(64), text: z.string().max(300) }))
      .max(8)
      .meta({ description: 'Every one must be acknowledged at confirm.' }),
    warnings: z.array(z.string().max(200)).max(8).meta({ description: 'Warnings to show; they do not block.' }),
    /** What may stay in the wallet up to the slippage (B1). */
    dustNote: z.string().max(200).nullable().meta({ description: 'What may stay in the wallet up to the slippage.' }),
  })
  .meta({ description: 'What the user confirms once. Display only: nothing in it is signed.' });

const limitOrderOperationSchema = /* @__PURE__ */ z.object({
  id: publicId.meta({ description: "The operation's id." }),
  kind: z.literal('limit-order').meta({ description: 'What the operation does.' }),
  subjects: z.array(subjectSchema).max(100).meta({
    description:
      'What the operation is about: every position, wallet or pool its request names, up to the 100 positions one request may close or claim from.',
  }),
  chain: caip2.nullable().meta({ description: 'The chain it runs on; null for one across chains.' }),
  wallet: walletRef.nullable().meta({ description: 'The wallet that signs.' }),
  status: z.enum(OPERATION_STATUSES).meta({
    description: "review until confirmed; then the chain's signals only; confirmed returns to pending on a reorg.",
  }),
  /** Present while the status is `review`. */
  review: operationReviewSchema.nullable().meta({ description: 'Present while the status is `review`.' }),
  /** The next step whose signed bytes are missing. */
  awaiting: z.object({ index }).nullable().meta({ description: 'The next step whose signed bytes are missing.' }),
  /** The latest attempt of the last step started (GAP-038). */
  txHash: z.string().max(128).nullable().meta({ description: 'The latest attempt of the last step started.' }),
  /** Display depth only; null on chains without a confirmed signal (ADR-0113). */
  confirmations: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .meta({ description: 'Display depth only; null on chains without a confirmed signal.' }),
  includedAt: z
    .string()
    .regex(/^\d+$/)
    .nullable()
    .meta({ description: 'The block the last step was included in, as text; null before.' }),
  /** Composed by the server from the decoded review. */
  summary: z.string().min(1).max(200).meta({ description: 'Composed by the server from the decoded review.' }),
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
   * Limit orders only; `status` stays the placement's lifecycle (GAP-027). The side and the stored price are what
   * the request asked for, so a history shows the order without parsing the summary; `inputBasis` labels what the
   * user typed (GAP-028).
   */
  order: z
    .object({
      state: z.enum(['unplaced', 'resting', 'filled', 'cancelled', 'expired']).meta({
        description: 'unplaced until placement succeeds, including review and failures before an order exists.',
      }),
      filledPercent: decimal,
      side: z.enum(['buy', 'sell']).meta({ description: 'Whether the order buys or sells the base token.' }),
      atUsd: decimal.meta({ description: 'The price it fills at, in US dollars per base token.' }),
      inputBasis: z
        .enum(['price', 'market-cap'])
        .meta({ description: 'What the user typed the target as; the stored target is always a price.' }),
    })
    .meta({ description: "Limit orders only; `status` stays the placement's lifecycle." }),
  error: z.object({ code: z.string().max(64), message: z.string().max(300) }).nullable(),
  source: z.literal('chain').meta({ description: 'Statuses after signing come from the chain only.' }),
  createdAt: unixSeconds.meta({ description: 'When the operation was created, in Unix seconds.' }),
  /** When the first signed bytes were stored. */
  submittedAt: unixSeconds.nullable().meta({ description: 'When the first signed bytes were stored.' }),
  updatedAt: unixSeconds.meta({ description: 'When the operation last changed, in Unix seconds.' }),
});

export const operationSchema = /* @__PURE__ */ z
  .discriminatedUnion('kind', [
    limitOrderOperationSchema,
    limitOrderOperationSchema.extend({
      kind: z.enum(OPERATION_KINDS).exclude(['limit-order']).meta({ description: 'What the operation does.' }),
      order: z.null().meta({ description: 'Null for every kind except limit-order.' }),
    }),
  ])
  .meta({ description: 'An operation: its kind, status, review while open, and steps.' });

export const confirmRequestSchema = /* @__PURE__ */ z
  .object({
    reviewHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .meta({ description: 'The hash of the review the user confirms; a changed review is refused.' }),
    /** Every acknowledgement id of the review. */
    acknowledged: z.array(z.string().max(64)).max(8).meta({ description: 'Every acknowledgement id of the review.' }),
    stepUpId: publicId.optional().meta({ description: 'The step-up proof a review with stepUpRequired needs.' }),
    /** Linked EVM wallets only, from the client's EIP-5792 check. */
    capabilities: z
      .object({
        atomic: z.boolean().meta({ description: 'Whether the wallet can send the steps as one atomic batch.' }),
      })
      .optional()
      .meta({ description: "Linked EVM wallets only, from the client's EIP-5792 check." }),
  })
  .meta({ description: "The user's one confirmation of a review." });

const toSignBase = /* @__PURE__ */ z.object({
  index,
  step: z.enum(OPERATION_STEPS),
  chain: caip2,
  from: z.string().max(64),
  /** `min(confirmedAt + 20 s, lastValidBlockHeight − margin)`: about 8 s on Solana (B2). */
  signBy: unixSeconds.meta({
    description: 'When the signed bytes must be in, in Unix seconds: 20 s after confirm, sooner on Solana (about 8 s).',
  }),
  /** Broadcast only after this index is included: steps go one after another (B1). */
  sendAfter: index
    .nullable()
    .meta({ description: 'Broadcast only after this index is included: steps go one after another.' }),
});
const evmAddress = /* @__PURE__ */ z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const unsignedHash = /* @__PURE__ */ z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/);

type EvmTypedDataValue =
  | string
  | number
  | boolean
  | null
  | EvmTypedDataValue[]
  | { [key: string]: EvmTypedDataValue | undefined };

/** Permit2 amounts stay in base units, including in nested details and batches; numeric metadata is integer. */
export const evmTypedDataValueSchema: z.ZodType<EvmTypedDataValue> = /* @__PURE__ */ z
  .lazy(() =>
    z.union([
      z.string(),
      z.number().int(),
      z.boolean(),
      z.null(),
      z.array(evmTypedDataValueSchema),
      z.object({ amount: units.optional() }).catchall(evmTypedDataValueSchema),
    ]),
  )
  .meta({ description: 'An EVM typed-data value: token amounts are base-unit text; numeric metadata is integer.' });

/** One thing to sign. Embedded wallets get every field fixed by the server; a linked EVM wallet signs and sends. */
export const toSignSchema = /* @__PURE__ */ z
  .discriminatedUnion('format', [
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
      typedData: z.object({ amount: units.optional() }).catchall(evmTypedDataValueSchema),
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
  ])
  .meta({
    description:
      'One thing to sign. An embedded wallet gets every field fixed by the server; a linked EVM wallet signs and sends itself.',
  });

export const signingPlanSchema = /* @__PURE__ */ z
  .object({
    operation: operationSchema,
    toSign: z.array(toSignSchema).min(1).max(STEP_LIMIT).meta({ description: 'The steps to sign, one after another.' }),
    /** The earliest `signBy` of the items. */
    signBy: unixSeconds.meta({ description: 'The earliest `signBy` of the items.' }),
  })
  .meta({ description: 'What to sign, in order, and by when.' });

/** Signed bytes (embedded) or the hash a linked wallet sent. Idempotent by operation, index and bytes hash. */
export const submitTransactionSchema = /* @__PURE__ */ z
  .union([
    z.strictObject({
      bytes: z
        .string()
        .min(1)
        .max(262_144)
        .meta({ description: 'The signed transaction of an embedded wallet, serialized.' }),
    }),
    z.strictObject({
      txHash: z
        .string()
        .min(1)
        .max(128)
        .meta({ description: 'The hash of the transaction a linked wallet sent itself.' }),
    }),
  ])
  .meta({ description: 'The signed bytes of a step, or the hash a linked wallet sent.' });

/** A speed-up or cancel of a stuck step: a new attempt with the same nonce (H2). Answered with a one-item plan. */
export const attemptRequestSchema = /* @__PURE__ */ z
  .object({
    action: z
      .enum(['speed-up', 'cancel'])
      .meta({ description: 'Speed the step up, or cancel it with a zero-value transaction at the same nonce.' }),
    index,
  })
  .meta({ description: 'A speed-up or cancel of a stuck step, at the same nonce.' });

export const operationListQuerySchema = /* @__PURE__ */ z.object({
  kind: z.enum(OPERATION_KINDS).optional().meta({ description: 'Only operations of this kind.' }),
  /** `type:id`, for example `wallet:evm:0xabc` or a pool's path. */
  subject: z
    .string()
    .min(3)
    .max('operation:'.length + 200)
    .regex(/^(pool|position|wallet|token|operation|account):.+$/)
    .optional()
    .meta({
      description:
        "Only operations about this subject, as type:id, for example `wallet:evm:0xabc` or a pool's path. A pool also matches the account's positions in it.",
    }),
  status: z.enum(['open', 'final']).optional().meta({ description: 'Only open operations, or only final ones.' }),
  cursor: z.string().min(1).max(64).optional().meta({ description: 'The nextCursor of the previous page.' }),
  limit: z.coerce.number().int().min(1).max(100).default(20).meta({ description: 'How many operations per page.' }),
});

export const operationPageSchema = /* @__PURE__ */ z
  .object({
    items: z.array(operationSchema).max(100).meta({ description: 'Operations, newest first.' }),
    nextCursor,
    asOf: unixSeconds.meta({ description: 'When this answer was read, in Unix seconds.' }),
  })
  .meta({ description: "A page of the account's operations, newest first." });

export const operationPathSchema = /* @__PURE__ */ z.object({
  id: publicId.meta({ description: "The operation's id." }),
});
export const transactionPathSchema = /* @__PURE__ */ z.object({
  id: publicId.meta({ description: "The operation's id." }),
  index: z.coerce.number().int().pipe(index).meta({ description: "The step's place in the operation, from 0." }),
});

/** 409 `review_superseded`: the fresh build left the confirmed bounds; here is the new review (ADR-0111). */
export const reviewSupersededProblemSchema = /* @__PURE__ */ problemSchema
  .extend({
    code: z.literal('review_superseded'),
    review: operationReviewSchema.meta({ description: 'The new review to show and confirm.' }),
  })
  .meta({
    description: '409 review_superseded: the fresh build left the confirmed bounds; the new review is attached.',
  });

/** 409 `sign_window_passed`: `signBy` passed; a fresh plan inside the confirmed bounds. */
export const signWindowProblemSchema = /* @__PURE__ */ problemSchema
  .extend({
    code: z.literal('sign_window_passed'),
    plan: signingPlanSchema.meta({ description: 'A fresh plan inside the confirmed bounds, to sign now.' }),
  })
  .meta({
    description: '409 sign_window_passed: signBy passed; a fresh plan inside the confirmed bounds is attached.',
  });

export type OperationKind = (typeof OPERATION_KINDS)[number];
export type OperationStatus = (typeof OPERATION_STATUSES)[number];
export type OperationRequest = z.infer<typeof operationRequestSchema>;
export type OperationReview = z.infer<typeof operationReviewSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type SigningPlan = z.infer<typeof signingPlanSchema>;
export type ToSign = z.infer<typeof toSignSchema>;
export const isFinal = (status: OperationStatus) => (FINAL_STATUSES as readonly string[]).includes(status);
export type OperationStep = Operation['steps'][number]['step'];
