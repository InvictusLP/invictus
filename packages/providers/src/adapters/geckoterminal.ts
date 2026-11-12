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

export const MAX_DESCRIPTION = 2_000;
export const MAX_LINKS = 16;
/** A social handle as GeckoTerminal gives it: a name or a short path, never a URL. */
const handle = z.string().regex(/^[A-Za-z0-9_.-]{1,60}(\/[A-Za-z0-9_.?=&-]{1,100}){0,3}$/);
const tokenDisplayInfo = z.object({
  data: z.object({
    attributes: z.object({
      description: z.string().max(20_000).nullish(),
      websites: z.array(z.string().max(500)).max(50).nullish(),
      twitter_handle: handle.nullish(),
      telegram_handle: handle.nullish(),
    }),
  }),
});

/** What a token declares about itself, as GeckoTerminal passes it on; every field is untrusted text. */
export type TokenDisplay = {
  description?: string;
  links: { label: string; url: string }[];
  socials: { label: string; url: string }[];
};

const MAX_URL = 500;

/** A website that is an https URL within the contract's length once written out; anything else is dropped. */
export const httpsUrl = (text: string): string | undefined => {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.href.length <= MAX_URL ? url.href : undefined;
  } catch {
    return undefined;
  }
};

/** GeckoTerminal token info for display: the description, the websites and the social accounts the token declares. */
export const geckoterminalTokenDisplay = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<TokenDisplay>> => {
  const fetched = await callJson(
    deps,
    `${BASE}/${network(chain)}/tokens/${encodeURIComponent(address)}/info`,
    tokenDisplayInfo,
  );
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const { description, websites, twitter_handle, telegram_handle } = fetched.body.data.attributes;
  const text = description?.trim();
  const value: TokenDisplay = {
    ...(text && text.length <= MAX_DESCRIPTION ? { description: text } : {}),
    links: (websites ?? [])
      .flatMap((site) => httpsUrl(site) ?? [])
      .slice(0, MAX_LINKS)
      .map((url) => ({ label: new URL(url).hostname.slice(0, 40), url })),
    socials: [
      ...(twitter_handle == null ? [] : [{ label: 'X', url: `https://x.com/${twitter_handle}` }]),
      ...(telegram_handle == null ? [] : [{ label: 'Telegram', url: `https://t.me/${telegram_handle}` }]),
    ],
  };
  if (value.description === undefined && value.links.length === 0 && value.socials.length === 0)
    return { reading: { unavailable: 'token declares nothing to display' }, cost: 1 };
  return { reading: { value, source: 'geckoterminal', observedAt: deps.now() }, cost: 1 };
};
