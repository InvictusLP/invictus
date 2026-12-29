// The account's wallets: what each holds (`GET /v1/me/wallets`), registering, renaming and removing one, and what may
// spend its tokens (`GET /v1/me/wallets/{id}/approvals`).
import * as z from '../builders.ts';
import {
  chainSlug,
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
 * 0.1 (no discovered holdings).
 */
const holdingSchema = /* @__PURE__ */ z.strictObject({
  token: tokenRefSchema,
  /** Of a stable coin or a wrapped asset: issued on this chain, or a bridge's token. Never added up as one. */
  issuance: z.enum(['canonical', 'bridged']).nullable().meta({
    description:
      "Of a stable coin or a wrapped asset: issued on this chain, or a bridge's token. Never added up as one.",
  }),
  amount: units,
  /** The part of `amount` held for an operation in flight: in the wallet, not spendable until it ends. */
  reserved: units.meta({
    description: 'The part of `amount` held for an operation in flight: in the wallet, not spendable until it ends.',
  }),
  /** `amount` less `reserved`, given by the API and never worked out in the browser. */
  available: units.meta({
    description: '`amount` less `reserved`, given by the API and never worked out in the browser.',
  }),
  /** On its way to this wallet by a bridge: not in `amount`, not in `valueUsd`, not spendable. */
  inTransit: units.meta({
    description: 'On its way to this wallet by a bridge: not in `amount`, not in `valueUsd`, not spendable.',
  }),
  priceUsd: usd,
  valueUsd: usd,
  /** The holding's part of its wallet, in percent; null while the wallet's value is unavailable. */
  percent: decimal.nullable().meta({
    description: "The holding's part of its wallet, in percent; null while the wallet's value is unavailable.",
  }),
});

export const walletListSchema = /* @__PURE__ */ z
  .object({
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
  })
  .meta({ description: "The account's wallets and the registry tokens each holds." });

/**
 * `POST /v1/me/wallets`: a wallet made or imported through Privy in the browser. The API checks that the Privy wallet
 * belongs to the session's user before storing it (fail closed); an import needs a step-up. At most five per family.
 */
export const walletCreateSchema = /* @__PURE__ */ z
  .object({
    family,
    name: z.string().min(1).max(40).meta({ description: 'The name to show for the wallet.' }),
    privyWalletId: z
      .string()
      .min(1)
      .max(128)
      .meta({ description: "The wallet's id at Privy; the API checks it belongs to the session's user." }),
    origin: z.enum(['created', 'imported']).meta({ description: 'Made in Privy, or imported from a key.' }),
    stepUpId: publicId.optional().meta({ description: 'The step-up proof an import needs.' }),
  })
  .refine((request) => request.origin !== 'imported' || request.stepUpId !== undefined, {
    message: 'an import needs a step-up',
    path: ['stepUpId'],
  })
  .meta({ description: 'A wallet made or imported through Privy, to register with the account.' });

export const walletRenameSchema = /* @__PURE__ */ z
  .object({ name: z.string().min(1).max(40).meta({ description: 'The name to show for the wallet.' }) })
  .meta({ description: "The wallet's new name." });
export const walletPathSchema = /* @__PURE__ */ z.object({
  id: walletRef.meta({ description: 'The wallet as family:address.' }),
});

export const APPROVAL_VIAS = ['direct', 'permit2', 'spl-delegate'] as const;

/** What may spend a token of the wallet: a direct allowance, a Permit2 sub-allowance or an SPL delegate. */
export const approvalSchema = /* @__PURE__ */ z
  .object({
    chain: chainSlug.meta({ description: 'The chain of the approval.' }),
    token: tokenRefSchema.meta({ description: 'The token that may be spent.' }),
    spender: z
      .object({
        address: z.string().min(1).max(64).meta({ description: "The spender's address." }),
        /** A known router or position manager; null when unknown. */
        label: z
          .string()
          .max(60)
          .nullable()
          .meta({ description: 'A known router or position manager; null when unknown.' }),
      })
      .meta({ description: 'Who may spend it.' }),
    via: z
      .enum(APPROVAL_VIAS)
      .meta({ description: 'A direct allowance, a Permit2 sub-allowance, or an SPL delegate.' }),
    allowance: units.meta({ description: "How much may be spent, in the token's base units." }),
    unlimited: z.boolean().meta({ description: 'True when the allowance has no practical limit.' }),
    /** The Permit2 expiry; null for one that does not expire. */
    expiresAt: unixSeconds
      .nullable()
      .meta({ description: 'When a Permit2 sub-allowance expires, in Unix seconds; null when it does not.' }),
    valueAtRiskUsd: usd.meta({
      description: 'What the spender could take now, in US dollars.',
    }),
    since: unixSeconds.meta({ description: 'When the approval was granted, in Unix seconds.' }),
  })
  .meta({ description: 'What may spend a token of the wallet.' });

export const approvalQuerySchema = /* @__PURE__ */ z.object({
  chain: chainSlug.optional().meta({ description: 'Only approvals on this chain.' }),
  cursor: z.string().min(1).max(64).optional().meta({ description: 'The nextCursor of the previous page.' }),
  limit: z.coerce.number().int().min(1).max(100).default(50).meta({ description: 'How many approvals per page.' }),
});

/** Approvals with a nonzero amount, the largest value at risk first. */
export const approvalPageSchema = /* @__PURE__ */ z
  .object({
    items: z.array(approvalSchema).max(100),
    nextCursor,
    asOf: unixSeconds,
  })
  .meta({ description: "A page of what may spend the wallet's tokens, the largest value at risk first." });

export type WalletList = z.infer<typeof walletListSchema>;
export type Approval = z.infer<typeof approvalSchema>;
