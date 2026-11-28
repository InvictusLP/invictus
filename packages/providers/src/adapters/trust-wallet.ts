import type { ChainSlug } from '@invictus/core';
import { getAddress } from 'viem';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import type { TokenDisplay } from './geckoterminal.ts';

const BASE = 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains';
/** The repository's folder of each chain it covers; a chain it does not cover is not asked. */
const FOLDER: Partial<Record<ChainSlug, string>> = {
  ethereum: 'ethereum',
  bsc: 'smartchain',
  base: 'base',
  solana: 'solana',
};
const MAX_LINKS = 16;
const MAX_DESCRIPTION = 2_000;
const MAX_URL = 500;
const SOCIAL: Readonly<Record<string, string>> = { x: 'X', twitter: 'X', telegram: 'Telegram' };

const info = z.object({
  description: z.string().max(20_000).nullish(),
  website: z.string().max(MAX_URL).nullish(),
  links: z
    .array(z.object({ name: z.string().max(40), url: z.string().max(MAX_URL) }))
    .max(50)
    .nullish(),
});

/** An https URL within the contract's length once written out; anything else is dropped. */
const httpsUrl = (text: string): string | undefined => {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.href.length <= MAX_URL ? url.href : undefined;
  } catch {
    return undefined;
  }
};

/**
 * What Trust Wallet's assets repository says of a token on a chain it covers: the description, the website and the
 * links the token declares, as untrusted text. The repository names an EVM token by its checksummed address, so the
 * address is checksummed before it is asked; a Solana mint is its own name. The file is served as plain text.
 */
export const trustWalletDisplay = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<TokenDisplay>> => {
  const folder = FOLDER[chain];
  if (folder === undefined) return { reading: { unavailable: 'chain not covered by the provider' }, cost: 0 };
  let name = address;
  if (chain !== 'solana') {
    try {
      name = getAddress(address);
    } catch {
      return { reading: { unavailable: 'not an address' }, cost: 0 };
    }
  }
  const fetched = await callJson(deps, `${BASE}/${folder}/assets/${encodeURIComponent(name)}/info.json`, info, {
    contentTypes: ['text/plain', 'application/json'],
  });
  if ('unavailable' in fetched) {
    // A token the repository does not list is a 404: no answer, not a failure to ask again.
    const reason = fetched.unavailable === 'status 404' ? 'token not known to the provider' : fetched.unavailable;
    return { reading: { unavailable: reason }, cost: 1 };
  }
  const { description, website, links } = fetched.body;
  const text = description?.trim();
  const site = website == null ? undefined : httpsUrl(website);
  const declared = (links ?? []).flatMap((link) => {
    const url = httpsUrl(link.url);
    return url === undefined ? [] : [{ name: link.name.toLowerCase(), url }];
  });
  const value: TokenDisplay = {
    ...(text && text.length <= MAX_DESCRIPTION ? { description: text } : {}),
    links: [
      ...(site === undefined ? [] : [{ label: new URL(site).hostname.slice(0, 40), url: site }]),
      ...declared.filter(({ name }) => SOCIAL[name] === undefined).map(({ name, url }) => ({ label: name, url })),
    ].slice(0, MAX_LINKS),
    socials: declared.flatMap(({ name, url }) => (SOCIAL[name] === undefined ? [] : [{ label: SOCIAL[name], url }])),
  };
  if (value.description === undefined && value.links.length === 0 && value.socials.length === 0)
    return { reading: { unavailable: 'token declares nothing to display' }, cost: 1 };
  return { reading: { value, source: 'trust-wallet', observedAt: deps.now() }, cost: 1 };
};

const tokenFile = z.object({
  name: z.string().min(1).max(100),
  symbol: z.string().min(1).max(40),
  decimals: z.number().int().min(0).max(255),
  status: z.string().max(40).optional(),
});

/** What the repository says of a token it lists as active; every field is untrusted text. */
export type TrustWalletToken = { name: string; symbol: string; decimals: number };

/**
 * One token's `info.json` from Trust Wallet's assets repository. The repository names an EVM token by its checksummed
 * address, so the path is built from `getAddress`; a Solana mint is exact. GitHub serves the file as `text/plain`. A
 * token the repository does not list is a 404 and `unavailable`; one it marks other than `active` is not read. The
 * logo is not read: a logo path is a guess until a request proves it, and our own CDN serves what is shown.
 */
export const trustWalletToken = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<TrustWalletToken>> => {
  const folder = FOLDER[chain];
  if (folder === undefined) return { reading: { unavailable: 'chain is not in the repository' }, cost: 0 };
  let id = address;
  if (chain !== 'solana') {
    try {
      id = getAddress(address);
    } catch {
      return { reading: { unavailable: 'not an address' }, cost: 0 };
    }
  }
  const fetched = await callJson(deps, `${BASE}/${folder}/assets/${encodeURIComponent(id)}/info.json`, tokenFile, {
    contentTypes: ['text/plain', 'application/json'],
  });
  if ('unavailable' in fetched)
    return {
      reading: {
        unavailable: fetched.unavailable === 'status 404' ? 'token not known to the provider' : fetched.unavailable,
      },
      cost: 1,
    };
  const { name, symbol, decimals, status } = fetched.body;
  if (status !== undefined && status !== 'active')
    return { reading: { unavailable: `provider marks the token ${status}` }, cost: 1 };
  return { reading: { value: { name, symbol, decimals }, source: 'trust-wallet', observedAt: deps.now() }, cost: 1 };
};
