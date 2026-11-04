import type { ChainSlug } from '@invictus/core';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import type { SecurityAnswer } from './security.ts';

const BASE = 'https://api.geckoterminal.com/api/v2/networks';

/** The network id GeckoTerminal uses for a chain; every other chain's id is its slug. */
const network = (chain: ChainSlug): string => (chain === 'ethereum' ? 'eth' : chain);

const PERCENT_DECIMALS = 6;
/** GeckoTerminal gives a percent as text or as a number; either becomes decimal text, never an exponent. */
const percentText = z
  .union([z.string().regex(/^\d{1,3}(\.\d{1,12})?$/), z.number().min(0).max(100)])
  .transform((value) => (typeof value === 'number' ? value.toFixed(PERCENT_DECIMALS) : value));

const tokenInfo = z.object({
  data: z.object({
    attributes: z.object({
      // `"unknown"` is an answer too: the provider has no verdict.
      is_honeypot: z.union([z.boolean(), z.literal('unknown')]).optional(),
      holders: z
        .object({
          count: z.number().int().nonnegative().nullable(),
          distribution_percentage: z.object({ top_10: percentText.nullable() }).nullable(),
        })
        .optional(),
    }),
  }),
});

const pool = z.object({
  data: z.object({ attributes: z.object({ locked_liquidity_percentage: percentText.nullable() }) }),
});

/** GeckoTerminal token info: its honeypot verdict, holder count and the share of the top ten holders. */
export const geckoterminalTokenSecurity = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<SecurityAnswer>> => {
  const fetched = await callJson(
    deps,
    `${BASE}/${network(chain)}/tokens/${encodeURIComponent(address)}/info`,
    tokenInfo,
  );
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const { is_honeypot, holders } = fetched.body.data.attributes;
  const top = holders?.distribution_percentage?.top_10;
  const value: SecurityAnswer = {
    checks: typeof is_honeypot === 'boolean' ? [{ check: 'honeypot', risk: is_honeypot ? 'danger' : 'none' }] : [],
    ...(holders?.count == null ? {} : { holders: holders.count }),
    ...(top == null ? {} : { topHoldersPercent: top }),
  };
  const read = value.checks.length > 0 || value.holders !== undefined || value.topHoldersPercent !== undefined;
  return {
    reading: read
      ? { value, source: 'geckoterminal', observedAt: deps.now() }
      : { unavailable: 'provider has no figure for the token' },
    cost: 1,
  };
};

/** The share of a pool's liquidity that is locked, where GeckoTerminal reports one. */
export const geckoterminalLockedLiquidity = async (
  deps: Deps,
  chain: ChainSlug,
  poolAddress: string,
): Promise<Answered<Pick<SecurityAnswer, 'lockedLiquidityPercent'>>> => {
  const fetched = await callJson(deps, `${BASE}/${network(chain)}/pools/${encodeURIComponent(poolAddress)}`, pool);
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const locked = fetched.body.data.attributes.locked_liquidity_percentage;
  if (locked === null) return { reading: { unavailable: 'provider reports no lock figure for the pool' }, cost: 1 };
  return {
    reading: { value: { lockedLiquidityPercent: locked }, source: 'geckoterminal', observedAt: deps.now() },
    cost: 1,
  };
};
