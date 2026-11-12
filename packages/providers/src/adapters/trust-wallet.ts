import type { ChainSlug } from '@invictus/core';
import { getAddress } from 'viem';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import { httpsUrl, MAX_DESCRIPTION, MAX_LINKS, type TokenDisplay } from './geckoterminal.ts';

const BASE = 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains';

/** The folder of the assets repository for each chain it covers, as the allocation lists them; BSC is `smartchain`. */
const FOLDER: Partial<Record<ChainSlug, string>> = {
  ethereum: 'ethereum',
  bsc: 'smartchain',
  base: 'base',
  solana: 'solana',
};

/** The repository serves its files as plain text. */
const CONTENT_TYPES = ['text/plain'] as const;

const SOCIAL: Readonly<Record<string, string>> = {
  twitter: 'X',
  telegram: 'Telegram',
  discord: 'Discord',
  reddit: 'Reddit',
};

const info = z.object({
  description: z.string().max(20_000).nullish(),
  website: z.string().max(500).nullish(),
  status: z.string().max(40).nullish(),
  links: z
    .array(z.object({ name: z.string().max(60), url: z.string().max(500) }))
    .max(100)
    .nullish(),
});

/** The key the repository files an asset under: an EVM address in its EIP-55 form, a Solana mint as written. */
const keyOf = (chain: ChainSlug, address: string): string | undefined => {
  if (chain === 'solana') return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? address : undefined;
  return /^0x[0-9a-fA-F]{40}$/.test(address) ? getAddress(address) : undefined;
};

/**
 * What Trust Wallet's assets repository says of a token: its description, website and social links. The files are
 * static, so a read costs no quota. A token with no file, an inactive one, or one that declares nothing is unavailable
 * with the reason; every field is untrusted text, and only https links are kept.
 */
export const trustWalletToken = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<TokenDisplay>> => {
  const folder = FOLDER[chain];
  if (folder === undefined) return { reading: { unavailable: 'chain is not one the provider lists' }, cost: 0 };
  const key = keyOf(chain, address);
  if (key === undefined) return { reading: { unavailable: 'not a token address of the chain' }, cost: 0 };
  const fetched = await callJson(deps, `${BASE}/${folder}/assets/${key}/info.json`, info, {
    contentTypes: CONTENT_TYPES,
  });
  if ('unavailable' in fetched)
    return {
      reading: {
        unavailable: fetched.unavailable === 'status 404' ? 'token not known to the provider' : fetched.unavailable,
      },
      cost: 0,
    };
  const { description, website, status, links } = fetched.body;
  if (status != null && status !== 'active') return { reading: { unavailable: 'token is not active' }, cost: 0 };
  const text = description?.trim();
  const site = website == null ? undefined : httpsUrl(website);
  const value: TokenDisplay = {
    ...(text && text.length <= MAX_DESCRIPTION ? { description: text } : {}),
    links: (site === undefined ? [] : [site])
      .slice(0, MAX_LINKS)
      .map((url) => ({ label: new URL(url).hostname.slice(0, 40), url })),
    socials: (links ?? []).flatMap(({ name, url }) => {
      const label = SOCIAL[name.toLowerCase()];
      const https = label === undefined ? undefined : httpsUrl(url);
      return https === undefined || label === undefined ? [] : [{ label, url: https }];
    }),
  };
  if (value.description === undefined && value.links.length === 0 && value.socials.length === 0)
    return { reading: { unavailable: 'token declares nothing to display' }, cost: 0 };
  return { reading: { value, source: 'trust-wallet', observedAt: deps.now() }, cost: 0 };
};
