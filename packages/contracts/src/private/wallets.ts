// The account's wallets: what each holds (`GET /v1/me/wallets`), registering, renaming and removing one, and what may
// spend its tokens (`GET /v1/me/wallets/{id}/approvals`, FR-049).
import { z } from 'zod';
import {
  caip2,
  decimal,
  family,
  nextCursor,
  publicId,
  tokenRefSchema,
  units,
  unixSeconds,
  usd,
  walletRef,
} from '../common.ts';

/**
 * A token the wallet holds on the token's chain, in base units at `token.decimals`. Only registry tokens are listed in
 * 0.1 (owner, O-3: no discovered holdings).
 */
const holdingSchema = /* @__PURE__ */ z.strictObject({
  token: tokenRefSchema,
  /** Of a stable coin or a wrapped asset: issued on this chain, or a bridge's token. Never added up as one. */
  issuance: z.enum(['canonical', 'bridged']).nullable(),
  amount: units,
  /** The part of `amount` held for an operation in flight: in the wallet, not spendable until it ends. */
  reserved: units,
  /** `amount` less `reserved`, given by the API and never worked out in the browser. */
  available: units,
  /** On its way to this wallet by a bridge: not in `amount`, not in `valueUsd`, not spendable. */
  inTransit: units,
  priceUsd: usd,
  valueUsd: usd,
  /** The holding's part of its wallet, in percent; null while the wallet's value is unavailable. */
  percent: decimal.nullable(),
});

export const walletListSchema = /* @__PURE__ */ z.object({
  totalUsd: usd,
  wallets: z
    .array(
      z.object({
        id: walletRef,
        name: z.string().min(1).max(40),
        kind: z.enum(['embedded', 'linked']),
        family,
        address: z.string().min(1).max(64),
        valueUsd: usd,
        percent: decimal.nullable(),
        holdings: z.array(holdingSchema).max(100),
      }),
    )
    .max(20),
  asOf: unixSeconds,
});

/**
 * `POST /v1/me/wallets`: a wallet made or imported through Privy in the browser. The API checks that the Privy wallet
 * belongs to the session's user before storing it (fail closed); an import needs a step-up. At most five per family.
 */
export const walletCreateSchema = /* @__PURE__ */ z
  .object({
    family,
    name: z.string().min(1).max(40),
    privyWalletId: z.string().min(1).max(128),
    origin: z.enum(['created', 'imported']),
    stepUpId: publicId.optional(),
  })
  .refine((request) => request.origin !== 'imported' || request.stepUpId !== undefined, {
    message: 'an import needs a step-up',
    path: ['stepUpId'],
  });

export const walletRenameSchema = /* @__PURE__ */ z.object({ name: z.string().min(1).max(40) });
export const walletPathSchema = /* @__PURE__ */ z.object({ id: walletRef });

export const APPROVAL_VIAS = ['direct', 'permit2', 'spl-delegate'] as const;

/** What may spend a token of the wallet: a direct allowance, a Permit2 sub-allowance or an SPL delegate. */
export const approvalSchema = /* @__PURE__ */ z.object({
  chain: caip2,
  token: tokenRefSchema,
  spender: z.object({
    address: z.string().min(1).max(64),
    /** A known router or position manager; null when unknown. */
    label: z.string().max(60).nullable(),
  }),
  via: z.enum(APPROVAL_VIAS),
  allowance: units,
  unlimited: z.boolean(),
  /** The Permit2 expiry; null for one that does not expire. */
  expiresAt: unixSeconds.nullable(),
  valueAtRiskUsd: usd,
  since: unixSeconds,
});

export const approvalQuerySchema = /* @__PURE__ */ z.object({
  chain: caip2.optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Approvals with a nonzero amount, the largest value at risk first. */
export const approvalPageSchema = /* @__PURE__ */ z.object({
  items: z.array(approvalSchema).max(100),
  nextCursor,
  asOf: unixSeconds,
});

export type WalletList = z.infer<typeof walletListSchema>;
export type Approval = z.infer<typeof approvalSchema>;
