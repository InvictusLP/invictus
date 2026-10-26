// The building blocks every shape of the contract uses: numbers as text, the value-state envelope, token references
// with their decimals, identities and pages. Schema construction is pure, so unused shapes drop out of a bundle.
import { createPoolIdentity, DECIMAL_PATTERN, isUnits, UNITS_PATTERN } from '@invictus/core';
import { z } from 'zod';

/** Prices, USD and percents: exact decimal text. Never a binary float, and never a token amount (that is `units`). */
export const decimal = /* @__PURE__ */ z.string().max(80).regex(DECIMAL_PATTERN, 'not a decimal string');

/**
 * A token amount in base units: a nonnegative integer string that fits a uint256, read beside the token's
 * `decimals` (ADR-0024, owner decision D-1). `1.5` USDC travels as `1500000`.
 */
export const units = /* @__PURE__ */ z
  .string()
  .regex(UNITS_PATTERN, 'not base units')
  .refine(isUnits, 'exceeds uint256')
  .describe('Token amount in base units (uint256 as a decimal integer string), read with the token decimals.');

/** A signed change of a token amount in base units, for what an operation moved in or out. */
export const signedUnits = /* @__PURE__ */ z
  .string()
  .regex(/^-?(?:0|[1-9][0-9]{0,77})$/, 'not signed base units')
  .refine((text) => isUnits(text.replace(/^-/, '')), 'exceeds uint256');

/** A point in time, in whole seconds since 1970. */
export const unixSeconds = /* @__PURE__ */ z.number().int().nonnegative();
export const count = /* @__PURE__ */ z.number().int().nonnegative();

/** A chain as a CAIP-2 id, for example `eip155:8453`. */
export const caip2 = /* @__PURE__ */ z.string().regex(/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/, 'not a CAIP-2 chain id');

/** An id the API made: random, never an internal row id (F GAP-096). */
export const publicId = /* @__PURE__ */ z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'not a public id');

/** The API's own text for the next page. A client sends it back unchanged and never reads it. */
export const cursor = /* @__PURE__ */ z.string().min(1).max(64);
export const nextCursor = /* @__PURE__ */ cursor.nullable();

/** An address the web may load or open: https, or a path on the web's own origin. Never `javascript:` or `data:`. */
export const webUrl = /* @__PURE__ */ z
  .string()
  .max(500)
  .regex(/^(https:\/\/|\/(?!\/))/, 'not https or a local path');

export const FAMILIES = ['evm', 'solana'] as const;
export const family = /* @__PURE__ */ z.enum(FAMILIES);

/** A wallet of the account, by family and address: `evm:0xabc…` or `solana:7xKX…`. */
export const walletRef = /* @__PURE__ */ z.string().regex(/^(evm|solana):[A-Za-z0-9]{1,57}$/, 'not a wallet reference');

/** A position by its pool and its reference in the pool (F GAP-096): longer than an id the API makes. */
export const positionId = /* @__PURE__ */ z.string().min(1).max(200);

export const VALUE_STATES = ['exact', 'stale', 'provisional', 'disputed', 'unavailable'] as const;
export type ValueState = (typeof VALUE_STATES)[number];

const source = /* @__PURE__ */ z.string().min(1).max(40);

/**
 * A value with the state it was delivered in (ADR-0024, ADR-0185). `exact` and `stale` carry the value; `provisional`
 * carries it with the one source it rests on; `disputed` carries both values that disagree, each with its source;
 * `unavailable` carries a reason and no value at all, so it can never be read as zero. Every branch is closed: a
 * field outside it is refused.
 */
export const measured = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('exact'), value, observedAt: unixSeconds }),
    z.strictObject({ status: z.literal('stale'), value, observedAt: unixSeconds }),
    z.strictObject({ status: z.literal('provisional'), value, observedAt: unixSeconds, source }),
    z
      .strictObject({
        status: z.literal('disputed'),
        values: z.tuple([z.strictObject({ value, source }), z.strictObject({ value, source })]),
        observedAt: unixSeconds,
      })
      .refine((disputed) => disputed.values[0].source !== disputed.values[1].source, {
        message: 'a dispute is between two sources',
        path: ['values'],
      }),
    z.strictObject({ status: z.literal('unavailable'), reason: z.string().min(1).max(200) }),
  ]);
export type Measured<T> =
  | { status: 'exact'; value: T; observedAt: number }
  | { status: 'stale'; value: T; observedAt: number }
  | { status: 'provisional'; value: T; observedAt: number; source: string }
  | {
      status: 'disputed';
      values: [{ value: T; source: string }, { value: T; source: string }];
      observedAt: number;
    }
  | { status: 'unavailable'; reason: string };

/** A US-dollar figure that can be unvalued: it is never a bare decimal that would show zero (GAP-065). */
export const usd = /* @__PURE__ */ measured(decimal);
export const percent = /* @__PURE__ */ measured(decimal);

/**
 * A token as every shape names it, with the decimals its base units are read at (D-1). `address` is the contract
 * or mint on `chain`, null for the chain's native coin.
 */
export const tokenRefSchema = /* @__PURE__ */ z.object({
  chain: caip2,
  address: z.string().min(1).max(64).nullable(),
  symbol: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  logoUrl: webUrl.nullable(),
  decimals: z.number().int().min(0).max(36),
});
export type TokenRef = z.infer<typeof tokenRefSchema>;

/** An amount of a token, in base units, and what it is worth in USD when that is known. */
export const tokenAmountSchema = /* @__PURE__ */ z.object({ token: tokenRefSchema, units, valueUsd: usd });
export type TokenAmount = z.infer<typeof tokenAmountSchema>;

/** A pool by its five parts; anything that is not a valid identity is refused, never guessed. */
export const poolIdentitySchema = /* @__PURE__ */ z
  .object({
    chain: caip2,
    protocol: z.string().min(1).max(32),
    variant: z.string().min(1).max(32),
    deployment: z.string().min(1).max(64),
    poolKey: z.object({ kind: z.enum(['address', 'id', 'account']), value: z.string().min(1).max(96) }),
  })
  .refine(
    (input) => {
      try {
        createPoolIdentity(input as Parameters<typeof createPoolIdentity>[0]);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'not a pool identity' },
  );
export type PoolIdentity = z.infer<typeof poolIdentitySchema>;

export const SUBJECT_TYPES = ['pool', 'position', 'wallet', 'token', 'operation', 'account', 'trader'] as const;
/** What an operation, an alert or a notification is about. */
export const subjectSchema = /* @__PURE__ */ z.object({
  type: z.enum(SUBJECT_TYPES),
  id: z.string().min(1).max(200),
});

/** `auto` is the default of the token's category (ADR-0189); a number is the user's own, never widened. */
export const slippage = /* @__PURE__ */ z.union([z.literal('auto'), decimal]);
export const SPEEDS = ['standard', 'fast', 'turbo'] as const;
