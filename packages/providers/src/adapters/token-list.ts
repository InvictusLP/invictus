import { type ChainSlug, chainIdOf } from '@invictus/core';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';

/** A token list of 20 000 tokens is about 4 MiB; a longer answer is refused whole. */
const MAX_BYTES = 4 * 2 ** 20;
const MAX_TOKENS = 20_000;

const token = z.object({
  chainId: z.number().int().positive(),
  address: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  symbol: z.string().min(1).max(40),
  decimals: z.number().int().min(0).max(255),
  logoURI: z.string().max(500).optional(),
});
const list = z.object({ tokens: z.array(token).max(MAX_TOKENS) });

/** What a token list says of a token; every field is untrusted text, and the logo is a source to re-host, never to show. */
export type ListedToken = { name: string; symbol: string; decimals: number; logoUrl?: string };

/** The tokens of one list by `chainId:address`, the address in lower case. */
export type TokenList = ReadonlyMap<string, ListedToken>;

const keyOf = (chainId: number, address: string) => `${chainId}:${address.toLowerCase()}`;

/** A logo that is an https URL; an `ipfs://` or `data:` source is dropped, since our own CDN is the only place a logo is served from. */
const httpsLogo = (text: string | undefined): string | undefined => {
  if (text === undefined) return undefined;
  try {
    return new URL(text).protocol === 'https:' ? text : undefined;
  } catch {
    return undefined;
  }
};

/**
 * One token list in the Token Lists format (`tokens` with `chainId`, `address`, `name`, `symbol`, `decimals`,
 * `logoURI`), fetched once for as many tokens as the caller looks up; the caller keeps it for as long as its policy
 * allows. A token listed twice for one chain keeps its first entry, as lists order by trust. The cost is one call.
 */
export const readTokenList = async (deps: Deps, url: string): Promise<Answered<TokenList>> => {
  const fetched = await callJson(deps, url, list, { maxBytes: MAX_BYTES });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const tokens = new Map<string, ListedToken>();
  for (const t of fetched.body.tokens) {
    const key = keyOf(t.chainId, t.address);
    if (tokens.has(key)) continue;
    const logoUrl = httpsLogo(t.logoURI);
    tokens.set(key, {
      name: t.name,
      symbol: t.symbol,
      decimals: t.decimals,
      ...(logoUrl === undefined ? {} : { logoUrl }),
    });
  }
  return { reading: { value: tokens, source: 'token-lists', observedAt: deps.now() }, cost: 1 };
};

/** The list's entry for an EVM token, or undefined: a list names a Solana token by a pseudo chain id this does not read. */
export const listedToken = (tokens: TokenList, chain: ChainSlug, address: string): ListedToken | undefined => {
  const id = chainIdOf(chain);
  return id.startsWith('eip155:') ? tokens.get(keyOf(Number(id.slice('eip155:'.length)), address)) : undefined;
};
