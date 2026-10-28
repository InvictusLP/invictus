// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT. `POST /v1/operations` and `GET /v1/operations/{id}` (docs/web-api.md, "/v1/operations": preview, confirm,
// status), as the web prototype needs them (WP-98). The brief that owns the real shapes (WP-39) replaces this file;
// nothing outside the web app and its mock API may rely on it until then. The client only shows what this says: it
// never marks an operation confirmed by a timer or by itself (owner, 2026-10-15). Reservation, idempotency,
// simulation, signing and settlement belong to the backend.
import { z } from 'zod';
import { decimal, unixSeconds } from '../public/index.ts';

/** What an operation does. One kind per thing a user confirms; a batch is one operation of several subjects. */
export const OPERATION_KINDS = [
  'create-position',
  'swap',
  /** A limit order of the pool's base token: placed, and filled when the price reaches it. */
  'limit-order',
  /**
   * DRAFT (owner, 2026-10-23): takes an open limit order off the book. Its subjects are the order's operation id, then
   * the pool's key. Once it is included the order reads `dropped`, with the error code `cancelled`: nothing filled, and
   * what it held is back in the wallet.
   */
  'cancel-order',
  /**
   * DRAFT (owner, 2026-10-23): a new pool of the base token, on a protocol of its chain, at a fee or a bin step and a
   * starting price. Its subjects are the two tokens; it moves no tokens of its own.
   */
  'create-pool',
  'zap',
  'add',
  'remove',
  'close',
  'claim-fees',
  'rebalance',
  'claim-rewards',
  'send',
  'transfer',
  'distribute',
  'consolidate',
  'bridge',
  'export-key',
] as const;

/**
 * Where an operation stands, as the backend reports it from the chain. `submitted`: accepted, not yet broadcast;
 * `pending`: broadcast, waiting for inclusion; `confirmed`: included, with `confirmations` of `required`; `finalized`:
 * past the chain's finality, final; `failed`: reverted or refused, with its reason; `dropped`: never included before
 * its deadline. The last three and `finalized` are final: a client stops watching. A limit order (owner, 2026-10-22)
 * stays `confirmed` while it rests on the book, open, and is `finalized` once it fills.
 */
export const OPERATION_STATUSES = ['submitted', 'pending', 'confirmed', 'finalized', 'failed', 'dropped'] as const;
export const FINAL_STATUSES = ['finalized', 'failed', 'dropped'] as const;

/**
 * The transactions of an operation that is sent as several (owner, 2026-10-22): on EVM there is no atomic zap
 * contract yet, so a zap approves, wraps, swaps, mints and pays its fee step one after another; removing liquidity
 * withdraws it and collects the tokens; a limit order approves and places the order. A chain that sends it as one
 * transaction, as Solana does, has no steps.
 */
export const OPERATION_STEPS = ['approve', 'wrap', 'swap', 'mint', 'withdraw', 'collect', 'order', 'fee'] as const;
export const STEP_STATUSES = ['waiting', 'pending', 'done', 'failed'] as const;

/**
 * What an operation moves, for the columns of a history (owner, 2026-10-22): the tokens and their worth in USD, and
 * for a limit order its side and the price or market cap it fills at (in USD). Null when it moves nothing to show.
 */
export const operationDetailSchema = /* @__PURE__ */ z
  .object({
    amounts: z.array(z.object({ symbol: z.string().min(1).max(32), amount: decimal })).max(2),
    valueUsd: decimal.nullable(),
    order: z
      .object({
        side: z.enum(['buy', 'sell']),
        target: z.enum(['price', 'market-cap']),
        atUsd: decimal,
      })
      .nullable(),
  })
  .nullable();

export const operationRequestSchema = /* @__PURE__ */ z.object({
  kind: z.enum(OPERATION_KINDS),
  /** What it acts on: position ids, a pool's key, wallet ids. At most 100, as the largest batch a page offers. */
  subjects: z.array(z.string().min(1).max(160)).min(1).max(100),
  /** The chain it is sent on (CAIP-2), or null for one that touches no chain, such as exporting a key. */
  chain: z.string().min(3).max(64).nullable(),
  /** What the user confirmed, in words, as the preview showed it: kept with the operation for its history. */
  summary: z.string().min(1).max(200),
  detail: operationDetailSchema.default(null),
});

export const operationSchema = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(OPERATION_KINDS),
  subjects: z.array(z.string().min(1).max(160)).max(100),
  chain: z.string().min(3).max(64).nullable(),
  status: z.enum(OPERATION_STATUSES),
  /** The transaction's hash or signature once broadcast; null before, and for an operation with no transaction. */
  txHash: z.string().min(1).max(128).nullable(),
  /** Blocks (or slots) on top of the one that included it, and how many the chain needs to call it final. */
  confirmations: z.number().int().nonnegative(),
  required: z.number().int().positive(),
  /** The block or slot that included it, as a decimal string; null until included. */
  includedAt: z.string().regex(/^\d+$/).nullable(),
  /** What the user confirmed, in words, as the request said it: the line of its history. */
  summary: z.string().min(1).max(200),
  detail: operationDetailSchema,
  /**
   * Each transaction of an operation sent as several, in order, with its own state and hash: a failure names the step
   * it failed at, and the steps after it stay `waiting`. Empty for an operation of one transaction.
   */
  steps: z
    .array(
      z.object({
        step: z.enum(OPERATION_STEPS),
        status: z.enum(STEP_STATUSES),
        txHash: z.string().min(1).max(128).nullable(),
      }),
    )
    .max(OPERATION_STEPS.length),
  /** Why it failed or was dropped, in words; null otherwise. */
  error: z.object({ code: z.string().min(1).max(64), message: z.string().min(1).max(200) }).nullable(),
  /**
   * Where the status comes from: `chain`, read from the chain by the backend; `preview`, the sample of the mock API,
   * where nothing is sent. A client says so wherever it shows a `preview` operation.
   */
  source: z.enum(['chain', 'preview']),
  submittedAt: unixSeconds,
  updatedAt: unixSeconds,
});

/**
 * `GET /v1/operations`: the account's operations, newest first, of one kind, one subject or one pool when asked. A
 * pool's history (owner, 2026-10-22) mixes its zaps, the actions on the user's positions in it and its limit orders.
 */
export const operationListQuerySchema = /* @__PURE__ */ z.object({
  kind: z.enum(OPERATION_KINDS).optional(),
  /** A position id, a pool's key or a wallet id: only the operations that act on it. */
  subject: z.string().min(1).max(160).optional(),
  /** A pool's key: the operations on the pool and on the account's positions in it. */
  pool: z.string().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const operationListSchema = /* @__PURE__ */ z.object({
  items: z.array(operationSchema).max(50),
  asOf: unixSeconds,
});

export type OperationKind = (typeof OPERATION_KINDS)[number];
export type OperationStep = (typeof OPERATION_STEPS)[number];
export type OperationList = z.infer<typeof operationListSchema>;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];
export type OperationRequest = z.infer<typeof operationRequestSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type OperationDetail = z.infer<typeof operationDetailSchema>;
export const isFinal = (status: OperationStatus) => (FINAL_STATUSES as readonly string[]).includes(status);
