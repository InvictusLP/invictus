// Schema construction is pure: unused contracts can be removed from browser bundles.
// `GET /v1/search`: pools by the symbols of their pair, or by an address. DRAFT for the web prototype (2026-10-13):
// the real shape is decided with the API (WP-50), which also finds tokens. A search is one index query of at most 20
// rows and never causes an upstream call (docs/cost.md), so a hit carries only what the API has stored for a pool:
// who it is, and six figures that are written when the pool's data changes. `volumeUsd` is the last hour, which
// says whether a pool is trading now; `feeAprPercent` is of the last day, which an hour is too short to carry.
import { z } from 'zod';
import { poolSummarySchema, unixSeconds } from './pools.ts';

const SEARCH_LIMIT = 20;
/** The longest text that is searched for. An address of any chain here is shorter. */
export const SEARCH_QUERY_LENGTH = 80;

export const searchQuerySchema = /* @__PURE__ */ z.object({
  /** What to look for. Empty asks for the pools a search opens with: the largest by liquidity. */
  q: z.string().max(SEARCH_QUERY_LENGTH).default(''),
  limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT).default(8),
});

const searchHitSchema = /* @__PURE__ */ poolSummarySchema
  .pick({
    identity: true,
    base: true,
    quote: true,
    feePercent: true,
    spacing: true,
    launchpad: true,
    hook: true,
    tags: true,
    // Stored figures only, each read by the pool's key: when the pool was created, the market cap of its token,
    // its liquidity, the volume of the last hour, and the fee APR of the last day.
    priceUsd: true,
    createdAt: true,
    tokenCreatedAt: true,
    marketCapUsd: true,
    tvlUsd: true,
    volumeUsd: true,
    feeAprPercent: true,
  })
  .extend({
    /** What the text matched: the pair's symbols, the pool's own address or id, or the address of one of its tokens. */
    matched: z.enum(['pair', 'pool', 'token']),
  });

export const searchResultSchema = /* @__PURE__ */ z.object({
  pools: z.array(searchHitSchema).max(SEARCH_LIMIT),
  asOf: unixSeconds,
});
export type SearchHit = z.infer<typeof searchHitSchema>;
export type SearchResult = z.infer<typeof searchResultSchema>;
