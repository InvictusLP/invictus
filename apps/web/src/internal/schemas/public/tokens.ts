// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT (owner, 2026-10-23). `GET /v1/tokens`: the Invictus token registry of one chain (N06, WP-23), as the token
// picker of the swap needs it. Only a token on the registry is valued and may be traded, so the picker lists nothing
// else. The real shape is decided with the API (WP-23, WP-36); nothing outside the web app and its mock API may rely
// on it until then.
import { z } from 'zod';
import { decimal, measured, unixSeconds } from './pools.ts';

/** The most tokens one answer lists. */
export const TOKEN_LIST_LIMIT = 100;
/** The longest text that is searched for: a name, a ticker, or an address of any chain. */
export const TOKEN_QUERY_LENGTH = 80;
/**
 * Why a token is on the registry: the chain's own coin, a stable coin, or a token the registry trusts. A token that is
 * not trusted is not listed at all.
 */
export const TOKEN_TIERS = ['native', 'stable', 'trusted'] as const;

export const tokenListQuerySchema = /* @__PURE__ */ z.object({
  /** The chain as a CAIP-2 id, for example `eip155:8453`. */
  chain: z.string().min(1).max(64),
  /** A name, a ticker or an address. Empty lists the chain's coins first, then the most traded tokens. */
  q: z.string().max(TOKEN_QUERY_LENGTH).default(''),
  limit: z.coerce.number().int().min(1).max(TOKEN_LIST_LIMIT).default(50),
});

export const registryTokenSchema = /* @__PURE__ */ z.object({
  symbol: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  /** The token's contract or mint on the chain. Null for the chain's native coin, which has none. */
  address: z.string().min(1).max(64).nullable(),
  logoUrl: z.string().nullable(),
  decimals: z.number().int().min(0).max(36),
  tier: z.enum(TOKEN_TIERS),
  priceUsd: measured(decimal),
});

export const tokenListSchema = /* @__PURE__ */ z.object({
  chain: z.string().min(1).max(64),
  tokens: z.array(registryTokenSchema).max(TOKEN_LIST_LIMIT),
  asOf: unixSeconds,
});

export type TokenListQuery = z.infer<typeof tokenListQuerySchema>;
export type RegistryToken = z.infer<typeof registryTokenSchema>;
export type TokenList = z.infer<typeof tokenListSchema>;
export type TokenTier = (typeof TOKEN_TIERS)[number];
