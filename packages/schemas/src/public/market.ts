// `GET /v1/search`, `/v1/tokens`, `/v1/tokens/{chain}/{address}`, `/v1/network`, `/v1/announcements` and
// `/v1/rates`: the same answer for every user, read from what the API stored. A request never causes an upstream call.
import * as z from '../builders.ts';
import { chainSlug, count, decimal, measured, sourceStampSchema, tokenRefSchema, unixSeconds, usd, webUrl } from '../common.ts';
import { tokenSecuritySchema } from './pool-detail.ts';
import { circulatingNeedsReview, poolSummaryObject } from './pools.ts';

const SEARCH_LIMIT = 20;
export const SEARCH_QUERY_LENGTH = 80;

export const searchQuerySchema = /* @__PURE__ */ z.object({
  /** What to look for. Empty asks for the pools a search opens with: the largest by liquidity. */
  q: z.string().max(SEARCH_QUERY_LENGTH).default('').meta({ description: 'Pair symbols, a token or a pool address; empty asks for the deepest pools.' }),
  limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT).default(8).meta({ description: 'How many hits at most.' }),
});

/** A hit carries only stored figures read by the pool's key: volume of the last hour, fee APR of the last day. */
const searchHitSchema = /* @__PURE__ */ poolSummaryObject
  .pick({
    identity: true,
    base: true,
    quote: true,
    feePercent: true,
    spacing: true,
    launchpad: true,
    hook: true,
    tags: true,
    priceUsd: true,
    createdAt: true,
    tokenCreatedAt: true,
    marketCapUsd: true,
    tvlUsd: true,
    volumeUsd: true,
    feeAprPercent: true,
    sources: true,
  })
  .extend({ matched: z.enum(['pair', 'pool', 'token']).meta({ description: 'What the query matched: the pair\'s symbols, the pool\'s address or a token\'s address.' }) })
  .superRefine(circulatingNeedsReview);

export const searchResultSchema = /* @__PURE__ */ z.object({
  pools: z.array(searchHitSchema).max(SEARCH_LIMIT).meta({ description: 'The pools found, the best match first.' }),
  asOf: unixSeconds.meta({ description: 'When the stored figures were computed, in Unix seconds.' }),
}).meta({ description: 'Pools found, with stored figures only.' });

export const TOKEN_LIST_LIMIT = 100;
export const TOKEN_QUERY_LENGTH = 80;
/** Why a token is on the registry. A token that is not trusted is not listed at all. */
export const TOKEN_TIERS = ['native', 'stable', 'trusted'] as const;

export const tokenListQuerySchema = /* @__PURE__ */ z.object({
  chain: chainSlug.meta({ description: 'The chain whose registry is listed.' }),
  q: z.string().max(TOKEN_QUERY_LENGTH).default('').meta({ description: 'Text to find tokens by; empty applies no text filter. Results remain capped by limit.' }),
  limit: z.coerce.number().int().min(1).max(TOKEN_LIST_LIMIT).default(50).meta({ description: 'How many tokens at most.' }),
});

export const registryTokenSchema = /* @__PURE__ */ tokenRefSchema.extend({
  tier: z.enum(TOKEN_TIERS).meta({ description: 'Why the token is listed: the chain\'s native token, a stablecoin, or a trusted token.' }),
  priceUsd: usd.meta({ description: 'The token\'s price in US dollars.' }),
});

export const tokenListSchema = /* @__PURE__ */ z
  .object({
    chain: chainSlug.meta({ description: 'The chain of every token listed.' }),
    tokens: z.array(registryTokenSchema).max(TOKEN_LIST_LIMIT).meta({ description: 'The matching tokens of the registry.' }),
    asOf: unixSeconds.meta({ description: 'When the registry was read, in Unix seconds.' }),
  })
  .refine((list) => list.tokens.every((token) => token.chain === list.chain), {
    message: 'tokens must belong to the response chain',
    path: ['tokens'],
  })
  .meta({ description: 'The trusted token registry of one chain.' });

export const tokenPathSchema = /* @__PURE__ */ z.object({
  chain: chainSlug.meta({ description: 'The chain the token is on.' }),
  address: z.string().min(1).max(64).meta({ description: 'The contract or mint of the token on that chain.' }),
});

/**
 * One token by its address, as the swap's token picker shows a pasted address: on the registry (verified, with its
 * tier) or not (`tier` null: unverified, swapped only once the user acknowledges it). Its security is read on the
 * server; a `danger` risk, or no answer at all, blocks a swap of an unverified token. 404 when no token
 * is at the address.
 */
export const tokenLookupSchema = /* @__PURE__ */ z
  .object({
    token: tokenRefSchema,
    tier: z
      .enum(TOKEN_TIERS)
      .nullable()
      .meta({ description: 'Its tier on the verified registry, or null when it is not on it: unverified.' }),
    security: measured(tokenSecuritySchema).meta({ description: 'Its security checks, read on the server.' }),
    priceUsd: usd,
    asOf: unixSeconds,
  })
  .meta({ description: 'One token by its address: whether it is on the verified registry, its security and price.' });

/** A link a token's issuer declared: https only, never `javascript:`, `data:` or any other scheme. */
const declaredUrl = /* @__PURE__ */ z
  .string()
  .max(500)
  .regex(/^https:\/\/[^\s\u0000-\u001f\u007f]+$/, 'not an https URL')
  .meta({ description: 'An https URL declared by the token; shown as text and opened only after the user chooses to.', format: 'uri' });
const declaredLink = /* @__PURE__ */ z.strictObject({ label: z.string().min(1).max(40), url: declaredUrl });

/** Text a third party declared about a token, with where and when it was read. Absent (null) when nobody declared it. */
const declared = <T extends z.ZodType>(value: T) => sourceStampSchema.extend({ value });

export const TOKEN_PAGE_LIST_LIMIT = 16;

/**
 * `GET /v1/tokens/{chain}/{address}`: the token page. Everything a third party declared (description, links, socials,
 * tags, creators, launchpad) is untrusted text with its source and time, bounded, and null where nothing was declared.
 */
export const tokenPageSchema = /* @__PURE__ */ tokenLookupSchema
  .extend({
    description: declared(z.string().min(1).max(2000)).nullable().meta({ description: 'What the token says about itself, as declared text.' }),
    links: declared(z.array(declaredLink).max(TOKEN_PAGE_LIST_LIMIT)).nullable().meta({ description: 'Websites and documents the token declared; https only.' }),
    socials: declared(z.array(declaredLink).max(TOKEN_PAGE_LIST_LIMIT)).nullable().meta({ description: 'Social accounts the token declared; https only.' }),
    tags: declared(z.array(z.string().min(1).max(40)).max(TOKEN_PAGE_LIST_LIMIT)).nullable().meta({ description: 'Labels given to the token.' }),
    creators: declared(z.array(z.string().min(1).max(64)).max(TOKEN_PAGE_LIST_LIMIT)).nullable().meta({ description: 'Addresses that created the token.' }),
    launchpad: declared(
      z.strictObject({
        id: z.string().min(1).max(32),
        name: z.string().min(1).max(64),
        graduation: z.discriminatedUnion('graduated', [
          z.strictObject({ graduated: z.literal(true), graduatedAt: unixSeconds.nullable() }),
          z.strictObject({ graduated: z.literal(false) }),
        ]),
      }),
    ).nullable().meta({ description: 'The launchpad the token came from and whether it graduated; null when unknown.' }),
  })
  .meta({ description: 'One token: registry status, price, security and what third parties declared about it, each with its source.' });

/** `GET /v1/network`: what the frame of the terminal shows about each chain. */
export const networkStatusSchema = /* @__PURE__ */ z.object({
  chains: z
    .array(
      z.object({
        chain: chainSlug,
        native: z.object({ symbol: z.string().min(1).max(16), priceUsd: usd }),
        /** What an ordinary swap costs in fees right now, in USD. */
        gasUsd: usd.meta({ description: 'What an ordinary swap costs in fees right now, in USD.' }),
        rpcs: z
          .array(
            z.object({
              id: z.string().min(1).max(32),
              name: z.string().min(1).max(32),
              latencyMs: measured(count),
            }),
          )
          .max(8),
      }),
    )
    .max(32),
  asOf: unixSeconds,
}).meta({ description: 'Per chain: the native coin\'s price, what an ordinary swap costs in gas, and each RPC provider\'s latency.' });

export const ANNOUNCEMENT_LEVELS = ['info', 'warning', 'critical'] as const;
const linkSchema = /* @__PURE__ */ z.object({ label: z.string().min(1).max(40), url: webUrl });

/** `GET /v1/announcements`: only what is current. A bar is in the answer while it applies. */
export const announcementsSchema = /* @__PURE__ */ z.object({
  version: z.string().min(1).max(64),
  updates: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(80),
        body: z.string().min(1).max(600),
        media: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('image'), url: webUrl, alt: z.string().max(160) }),
            z.object({ kind: z.literal('video'), url: webUrl, poster: webUrl, alt: z.string().max(160) }),
          ])
          .nullable(),
        link: linkSchema.nullable(),
      }),
    )
    .max(12),
  banners: z
    .array(
      z.object({
        /** A new id is a new bar: one a user closed stays closed only while its id is the same. */
        id: z.string().min(1).max(64).meta({ description: 'A new id is a new bar: one a user closed stays closed only while its id is the same.' }),
        level: z.enum(ANNOUNCEMENT_LEVELS),
        message: z.string().min(1).max(200),
        link: linkSchema.nullable(),
      }),
    )
    .max(3),
  asOf: unixSeconds,
}).meta({ description: 'Release notes and banners that apply now.' });

/**
 * What one US dollar is worth in each currency a user may show figures in (the browser never reads a rate
 * source itself). A rate the API could not read is `unavailable`, and the web then keeps US dollars: a figure is
 * never shown in a currency it was not converted to.
 */
export const exchangeRatesSchema = /* @__PURE__ */ z
  .object({
    base: z.literal('USD').meta({ description: 'The currency every rate converts from.' }),
    rates: z
      .array(
        z.object({
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .meta({ description: 'The currency, as an ISO 4217 code.' }),
          perUsd: measured(decimal.regex(/^(?!-)(?=.*[1-9])/, 'rate must be positive')).meta({
            description: 'How much of the currency one US dollar buys; strictly positive.',
          }),
        }),
      )
      .max(32)
      .refine((rates) => new Set(rates.map((rate) => rate.currency)).size === rates.length, {
        message: 'a currency is named once',
      }),
    source: z
      .object({
        name: z.string().min(1).max(40),
        url: webUrl,
        publishedOn: z.iso.date().meta({ description: 'The day the source published these rates.' }),
      })
      .nullable()
      .meta({ description: 'Where the rates come from, named where they are shown; null when none was read.' }),
  })
  .meta({ description: 'What one US dollar is worth in each display currency, from one source.' });

export type SearchResult = z.infer<typeof searchResultSchema>;
export type TokenList = z.infer<typeof tokenListSchema>;
export type TokenPage = z.infer<typeof tokenPageSchema>;
export type TokenLookup = z.infer<typeof tokenLookupSchema>;
export type RegistryToken = z.infer<typeof registryTokenSchema>;
export type NetworkStatus = z.infer<typeof networkStatusSchema>;
export type Announcements = z.infer<typeof announcementsSchema>;
export type SearchHit = SearchResult['pools'][number];
export type AnnouncementLevel = (typeof ANNOUNCEMENT_LEVELS)[number];
export type AnnouncementUpdate = Announcements['updates'][number];
export type AnnouncementBanner = Announcements['banners'][number];
export type ExchangeRates = z.infer<typeof exchangeRatesSchema>;
