// The building blocks every shape of the contract uses: numbers as text, the value-state envelope, token references
// with their decimals, identities and pages. Schema construction is pure, so unused shapes drop out of a bundle.
import { CHAIN_SLUGS, chainIdOf, createPoolIdentity, DECIMAL_PATTERN, isUnits, UNITS_PATTERN } from '@invictus/core';
import * as z from './builders.ts';

/** Prices, USD and percents: exact decimal text. Never a binary float, and never a token amount (that is `units`). */
export const decimal = /* @__PURE__ */ z
  .string()
  .max(80)
  .regex(DECIMAL_PATTERN, 'not a decimal string')
  .meta({ description: 'An exact decimal number as text; never a binary float (IEEE 754).', examples: ['1234.56'] });

/**
 * A token amount in base units: a nonnegative integer string that fits a uint256, read beside the token's
 * `decimals`. `1.5` USDC travels as `1500000`.
 */
export const units = /* @__PURE__ */ z
  .string()
  .regex(UNITS_PATTERN, 'not base units')
  .refine(isUnits, 'exceeds uint256')
  .meta({
    description:
      'A token amount in base units, a uint256 as integer text; divide by 10^decimals of its token to show it.',
    examples: ['1500000'],
  });

/** A signed change of a token amount in base units, for what an operation moved in or out. */
export const signedUnits = /* @__PURE__ */ z
  .string()
  .regex(/^-?(?:0|[1-9][0-9]{0,77})$/, 'not signed base units')
  .refine((text) => isUnits(text.replace(/^-/, '')), 'exceeds uint256')
  .meta({ description: 'A signed change of a token amount in base units: negative went out.', examples: ['-1500000'] });

/** A point in time, in whole seconds since 1970. */
export const unixSeconds = /* @__PURE__ */ z
  .number()
  .int()
  .nonnegative()
  .meta({ description: 'A point in time: Unix time in whole seconds, UTC.', examples: [1793145600] });
export const count = /* @__PURE__ */ z.number().int().nonnegative().meta({ description: 'A count of items.' });

/** A chain as a CAIP-2 id, for example `eip155:8453`. */
export const caip2 = /* @__PURE__ */ z
  .string()
  .regex(/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/, 'not a CAIP-2 chain id')
  .meta({
    description: 'A chain as a CAIP-2 id.',
    examples: ['eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'],
  });

/** A chain on the public wire: its lowercase slug. CAIP-2 ids stay inside (`caip2` above). */
export const chainSlug = /* @__PURE__ */ z.enum(CHAIN_SLUGS).meta({
  description: 'A chain by its slug.',
  examples: ['base', 'solana'],
});

/** An id the API made: random, never an internal row id. */
export const publicId = /* @__PURE__ */ z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'not a public id')
  .meta({ description: 'An opaque id made by the API.', examples: ['Xq3v9Kp2LmN8RtY4'] });

/** The API's own text for the next page. A client sends it back unchanged and never reads it. */
export const cursor = /* @__PURE__ */ z
  .string()
  .min(1)
  .max(64)
  .meta({ description: 'Opaque paging text from a previous page; sent back unchanged.' });
export const nextCursor = /* @__PURE__ */ cursor
  .nullable()
  .meta({ description: 'The cursor of the next page, or null on the last page.' });

/** An address the web may load or open: https, or a path on the web's own origin. Never `javascript:` or `data:`. */
export const webUrl = /* @__PURE__ */ z
  .string()
  .max(500)
  .regex(/^(https:\/\/|\/(?!\/))/, 'not https or a local path')
  .meta({ description: "An https URL, or a path on the web app's own origin.", format: 'uri-reference' });

/**
 * A logo on INVICTUS's own CDN, by the SHA-256 of its bytes. The API fetches a token's logo through the guarded fetch,
 * re-encodes it as a raster (never SVG) and stores it under this id; the web builds the address from its CDN origin,
 * so the browser never loads a logo from an address a token chose.
 */
export const logoId = /* @__PURE__ */ z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'not a logo id')
  .meta({ description: "A logo on INVICTUS's CDN, by the lowercase hex SHA-256 of its bytes." });

export const FAMILIES = ['evm', 'solana'] as const;
export const family = /* @__PURE__ */ z.enum(FAMILIES).meta({ description: 'The chain family: EVM or Solana.' });

/** A wallet of the account, by family and address: `evm:0xabc…` or `solana:7xKX…`. */
export const walletRef = /* @__PURE__ */ z
  .string()
  .regex(/^(evm|solana):[A-Za-z0-9]{1,57}$/, 'not a wallet reference')
  .meta({
    description: 'A wallet of the account as family:address.',
    examples: ['evm:0x4200000000000000000000000000000000000006'],
  });

/** A position by its pool and its reference in the pool: longer than an id the API makes. */
export const positionId = /* @__PURE__ */ z
  .string()
  .min(1)
  .max(200)
  .meta({ description: 'A position by its pool and its reference in the pool.' });

export const VALUE_STATES = ['exact', 'stale', 'provisional', 'disputed', 'unavailable'] as const;
export type ValueState = (typeof VALUE_STATES)[number];

const observedAt = /* @__PURE__ */ unixSeconds.meta({ description: 'When the value was read, in Unix seconds.' });
const source = /* @__PURE__ */ z.string().min(1).max(40).meta({ description: 'The source the value rests on.' });

/** Where and when a figure that is not read from our own chain data was obtained. */
export const sourceStampSchema = /* @__PURE__ */ z
  .strictObject({ source, observedAt })
  .meta({ description: 'Where and when a figure not read from our chain data was obtained.' });

export const unavailableSchema = /* @__PURE__ */ z.strictObject({
  status: z.literal('unavailable').meta({ description: 'No value; never shown as zero.' }),
  reason: z.string().min(1).max(200).meta({ description: 'Why there is no value; it is never zero.' }),
});

/**
 * A value with the state it was delivered in. `exact` and `stale` carry the value; `provisional`
 * carries it with the one source it rests on; `disputed` carries both values that disagree, each with its source;
 * `unavailable` carries a reason and no value at all, so it can never be read as zero. Every branch is closed: a
 * field outside it is refused.
 */
export const measured = <T extends z.ZodType>(value: T) =>
  z
    .discriminatedUnion('status', [
      z.strictObject({
        status: z.literal('exact').meta({ description: 'Current and from a trusted read.' }),
        value,
        observedAt,
      }),
      z.strictObject({
        status: z.literal('stale').meta({ description: 'Older than its freshness bound; shown with its age.' }),
        value,
        observedAt,
      }),
      z.strictObject({
        status: z.literal('provisional').meta({ description: 'Resting on one source, not yet confirmed.' }),
        value,
        observedAt,
        source,
      }),
      z
        .strictObject({
          status: z.literal('disputed').meta({ description: 'Two sources disagree; both values are given.' }),
          values: z
            .tuple([z.strictObject({ value, source }), z.strictObject({ value, source })])
            .meta({ description: 'The two values that disagree, each with its source.' }),
          observedAt,
        })
        .refine((disputed) => disputed.values[0].source !== disputed.values[1].source, {
          message: 'a dispute is between two sources',
          path: ['values'],
        }),
      unavailableSchema,
    ])
    .meta({
      description:
        'A value with its state: exact, stale (older than its freshness bound), provisional (one source), disputed ' +
        '(two sources disagree) or unavailable (no value, with a reason).',
    });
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

/** A US-dollar figure that can be unvalued: it is never a bare decimal that would show zero. */
export const usd = /* @__PURE__ */ measured(decimal).meta({ description: 'A US-dollar figure, measured.' });
export const percent = /* @__PURE__ */ measured(decimal).meta({ description: 'A percent (5 means 5%), measured.' });

/**
 * A token as every shape names it, with the decimals its base units are read at. `address` is the contract
 * or mint on `chain`, null for the chain's native coin.
 */
export const tokenRefSchema = /* @__PURE__ */ z
  .object({
    chain: chainSlug,
    address: z
      .string()
      .min(1)
      .max(64)
      .nullable()
      .meta({ description: 'The contract or mint on its chain; null for the native coin.' }),
    symbol: z.string().min(1).max(64).meta({ description: 'The ticker the token gives itself.' }),
    name: z.string().min(1).max(128).meta({ description: 'The name the token gives itself.' }),
    logo: logoId.nullable().meta({ description: "The logo on INVICTUS's CDN, or null when there is none." }),
    decimals: z.number().int().min(0).max(36).meta({ description: 'The decimals its base units are read at.' }),
  })
  .meta({ description: 'A token on its chain, with the decimals of its base units.' });
export type TokenRef = z.infer<typeof tokenRefSchema>;

/** An amount of a token, in base units, and what it is worth in USD when that is known. */
export const tokenAmountSchema = /* @__PURE__ */ z
  .object({ token: tokenRefSchema, units, valueUsd: usd })
  .meta({ description: 'An amount of a token in base units, and its worth in US dollars when known.' });
export type TokenAmount = z.infer<typeof tokenAmountSchema>;

/** A pool by its five parts; anything that is not a valid identity is refused, never guessed. */
export const poolIdentitySchema = /* @__PURE__ */ z
  .object({
    chain: chainSlug,
    protocol: z.string().min(1).max(32).meta({ description: 'The protocol, for example `uniswap`.' }),
    variant: z.string().min(1).max(32).meta({ description: 'The protocol version or pool type, for example `v3`.' }),
    deployment: z.string().min(1).max(64).meta({ description: 'The deployment of the variant on the chain.' }),
    poolKey: z
      .object({
        kind: z
          .enum(['address', 'id', 'account'])
          .meta({ description: 'A pool contract address, a singleton pool id, or a Solana account.' }),
        value: z.string().min(1).max(96).meta({ description: 'The address, id or account itself.' }),
      })
      .meta({ description: 'What the pool is known by within its deployment.' }),
  })
  .refine(
    (input) => {
      try {
        createPoolIdentity({ ...input, chain: chainIdOf(input.chain) } as Parameters<typeof createPoolIdentity>[0]);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'not a pool identity' },
  )
  .meta({
    description:
      'A pool by the five parts of its path; anything that is not a valid identity is refused, never guessed.',
  });
export type PoolIdentity = z.infer<typeof poolIdentitySchema>;

export const SUBJECT_TYPES = ['pool', 'position', 'wallet', 'token', 'operation', 'account', 'trader'] as const;
/** What an operation, an alert or a notification is about. */
export const subjectSchema = /* @__PURE__ */ z
  .object({
    type: z.enum(SUBJECT_TYPES).meta({ description: 'What kind of thing the subject is.' }),
    id: z.string().min(1).max(200).meta({ description: 'Its id: a pool path, a wallet reference, a public id.' }),
  })
  .meta({ description: 'What an operation, an alert or a notification is about.' });

/** `auto` is the default of the token's category; a number is the user's own, never widened. */
export const slippage = /* @__PURE__ */ z.union([z.literal('auto'), decimal]).meta({
  description: "Slippage in percent, or `auto` for the default of the token's category; never widened by the API.",
});
export const SPEEDS = ['standard', 'fast', 'turbo'] as const;
export type Subject = z.infer<typeof subjectSchema>;
