// `GET /v1/pools/{pool}/zap-quote` and `/swap-quote`: what a deposit or a swap would do now. A quote is shown, never
// signed: the operation's confirm re-quotes. Token amounts are base units with their token's decimals.
import * as z from '../builders.ts';
import { decimal, percent, SPEEDS, slippage, tokenAmountSchema, units, unavailableSchema, unixSeconds, usd } from '../common.ts';
import { TOKEN_CATEGORIES } from './pool-detail.ts';

/** How a bin pool deposit spreads over its bins; a pool on ticks or with no grid takes none. */
export const ZAP_STRATEGIES = ['spot', 'curve', 'bid-ask', 'custom'] as const;
/** What a deposit is paid with: the two tokens, or all of it from the chain's native or stable coin. */
export const DEPOSIT_FUNDS = ['tokens', 'native', 'stable'] as const;
export const ZAP_LIMIT_USD = { min: 1, max: 1_000_000 } as const;
/** Bins a bin pool deposit spans before it is warned of (Meteora DLMM program constants). */
export const BIN_WARNING = { caution: 70, danger: 434, most: 1400 } as const;
/** The swap sources asked at once, the best taken; `pool` is a quote computed in process from the pool's own math. */
export const SWAP_SOURCES = ['pool', 'jupiter', 'kyberswap', 'uniswap', '0x', 'lifi', 'velora', 'relay', 'mobula'] as const;
/** What may stand on the quote side of a swap: the pool's quote token, or the chain's native or stable coin. */
export const SWAP_COUNTERS = ['quote', 'native', 'stable'] as const;

const weights = /* @__PURE__ */ z.string().regex(/^\d{1,2}(,\d{1,2}){0,1399}$/);

export const zapQuoteQuerySchema = /* @__PURE__ */ z
  .object({
    /** Base units of the pool's base and quote token. */
    amountBase: units.default('0').meta({ description: 'The deposit\'s amount of the pool\'s base token, in base units.' }),
    amountQuote: units.default('0').meta({ description: 'The deposit\'s amount of the pool\'s quote token, in base units.' }),
    fund: z.enum(DEPOSIT_FUNDS).default('tokens').meta({ description: 'What the deposit is paid with: the two tokens, or all of it from the chain\'s native or stable coin.' }),
    balance: z.enum(['on', 'off']).default('on').meta({ description: '`on` swaps part of the deposit so it fits the range; `off` deposits the amounts as given.' }),
    range: z.enum(['full', 'custom']).meta({ description: 'The whole price range, or the custom range of low and high.' }),
    low: decimal.optional().meta({ description: 'The lower price of a custom range: one base token in the quote token.' }),
    high: decimal.optional().meta({ description: 'The upper price of a custom range: one base token in the quote token.' }),
    strategy: z.enum(ZAP_STRATEGIES).default('spot').meta({ description: 'How a bin pool deposit spreads over its bins; a pool on ticks takes none.' }),
    /** The share of each bin of the range, from the lowest bin up, 0 to 99. Required by `strategy=custom`. */
    weights: weights.optional().meta({ description: 'The share of each bin of the range from the lowest bin up, 0 to 99; required by strategy=custom.' }),
    slippage: slippage.default('auto').meta({ description: 'Slippage in percent, or auto for the default of the token\'s category.' }),
    speed: z.enum(SPEEDS).default('standard').meta({ description: 'How fast the transaction should be included; a faster speed pays a higher priority fee.' }),
  })
  .superRefine((query, context) => {
    if (query.range === 'custom')
      for (const field of ['low', 'high'] as const)
        if (query[field] === undefined)
          context.addIssue({ code: 'custom', path: [field], message: 'required for a custom range' });
    if (query.strategy === 'custom' && query.weights === undefined)
      context.addIssue({ code: 'custom', path: ['weights'], message: 'required for a custom strategy' });
  });

/** The route a swap takes and what the other sources offered; `receives` is base units of the bought token. */
export const swapRouteSchema = /* @__PURE__ */ z.object({
  source: z.enum(SWAP_SOURCES),
  hops: z
    .array(
      z.object({
        protocol: z.string().min(1).max(32),
        variant: z.string().min(1).max(32),
        from: z.string().min(1).max(16),
        to: z.string().min(1).max(16),
        sharePercent: decimal,
      }),
    )
    .min(1)
    .max(8),
  compared: z
    .array(z.object({ source: z.enum(SWAP_SOURCES), receives: units.nullable(), feePercent: decimal }))
    .min(1)
    .max(10),
});

export const zapQuoteSchema = /* @__PURE__ */ z.object({
  pays: z.array(tokenAmountSchema).min(1).max(2),
  deposit: z.object({ base: tokenAmountSchema, quote: tokenAmountSchema, shape: z.string().min(1).max(80) }),
  wrap: z.boolean(),
  swap: z
    .object({
      from: tokenAmountSchema,
      to: z.array(tokenAmountSchema).min(1).max(2),
      /** An unavailable impact blocks the deposit (F fix 3). */
      priceImpactPercent: percent.meta({ description: 'An unavailable impact blocks the deposit.' }),
      routes: z.number().int().positive().max(10),
      savedUsd: usd,
      route: swapRouteSchema,
    })
    .nullable(),
  /** The least of each token the deposit may receive at the slippage asked for, in base units. */
  minimum: z.object({ base: units, quote: units }).meta({ description: 'The least of each token the deposit may receive at the slippage asked for, in base units.' }),
  slippagePercent: decimal,
  slippageAuto: z.boolean(),
  category: z.enum(TOKEN_CATEGORIES),
  bins: z.number().int().positive().max(BIN_WARNING.most).nullable(),
  /** What opening the position costs: the network and the platform fee. */
  fees: z.object({
    networkUsd: usd,
    transactions: z.union([z.number().int().positive().max(8), unavailableSchema]),
    platformFeePercent: z.union([decimal, unavailableSchema]),
    platformFeeUsd: usd,
    platformDiscountUsd: usd,
    platformOpenUsd: usd,
    discountEndsAt: unixSeconds.nullable(),
    takenBy: z.union([z.enum(['swap', 'fee-step']), unavailableSchema]),
  }),
  warnings: z.array(z.string().min(1).max(200)).max(5),
  expiresAt: unixSeconds,
  asOf: unixSeconds,
}).meta({ description: 'What a deposit would do now. Shown, never signed: confirming the operation quotes again.' });

export const swapQuoteQuerySchema = /* @__PURE__ */ z.object({
  sell: z.enum(['base', 'quote']).default('quote').meta({ description: 'Which of the pool\'s tokens is sold.' }),
  /** Any two tokens, each by address or `native`; when both are given they are the swap. */
  pay: z.string().min(1).max(64).optional().meta({ description: 'The token paid, by address or `native`; with receive, any two tokens make the swap, and one off the registry is marked unverified.' }),
  receive: z.string().min(1).max(64).optional().meta({ description: 'The token received, by address or `native`.' }),
  counter: z.enum(SWAP_COUNTERS).default('quote').meta({ description: 'What stands on the other side of the swap: the pool\'s quote token, or the chain\'s native or stable coin.' }),
  /** Base units of the token sold. */
  amount: units.meta({ description: 'The amount of the token sold, in its base units.' }),
  slippage: slippage.default('auto').meta({ description: 'Slippage in percent, or auto for the default of the token\'s category.' }),
  speed: z.enum(SPEEDS).default('standard').meta({ description: 'How fast the transaction should be included; a faster speed pays a higher priority fee.' }),
});

export const swapQuoteSchema = /* @__PURE__ */ z.object({
  pays: tokenAmountSchema,
  receives: tokenAmountSchema,
  /** The least of the bought token the swap may give, in its base units. */
  minimum: units.meta({ description: 'The least of the bought token the swap may give, in its base units.' }),
  /** What one base token costs in the quote side's token at this swap, impact and fee included. */
  price: decimal.meta({ description: 'What one base token costs in the quote side\'s token at this swap, impact and fee included.' }),
  priceImpactPercent: percent,
  routes: z.number().int().positive().max(10),
  savedUsd: usd,
  route: swapRouteSchema,
  slippagePercent: decimal,
  slippageAuto: z.boolean(),
  category: z.enum(TOKEN_CATEGORIES),
  /** The swap's tokens that are not on the verified registry; the swap request must acknowledge each (fail closed). */
  unverified: z
    .array(z.enum(['pays', 'receives']))
    .max(2)
    .meta({ description: "The swap's tokens that are not on the verified registry; the swap must acknowledge each." }),
  fees: z.object({
    networkUsd: usd,
    swapFeePercent: decimal,
    swapFeeUsd: usd,
    swapFeeSymbol: z.string().min(1).max(16),
  }),
  warnings: z.array(z.string().min(1).max(200)).max(5),
  expiresAt: unixSeconds,
  asOf: unixSeconds,
}).meta({ description: 'What a swap would do now, the best of the asked sources. Shown, never signed: confirming the operation quotes again.' });

export type ZapQuote = z.infer<typeof zapQuoteSchema>;
export type ZapQuoteQuery = z.infer<typeof zapQuoteQuerySchema>;
export type SwapQuote = z.infer<typeof swapQuoteSchema>;
export type SwapQuoteQuery = z.infer<typeof swapQuoteQuerySchema>;
export type SwapRoute = z.infer<typeof swapRouteSchema>;
export type SwapSource = (typeof SWAP_SOURCES)[number];
export type ZapStrategy = (typeof ZAP_STRATEGIES)[number];
export type DepositFund = (typeof DEPOSIT_FUNDS)[number];
