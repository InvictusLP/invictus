import type { ChainSlug } from '@invictus/core';
import { getAddress } from 'viem';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';

const BASE = 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains';

/** The folder of each chain in Trust Wallet's assets repository; a chain it has no folder for is not asked. */
const FOLDER: Partial<Record<ChainSlug, string>> = {
  ethereum: 'ethereum',
  bsc: 'smartchain',
  base: 'base',
  solana: 'solana',
};

const info = z.object({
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
  const fetched = await callJson(deps, `${BASE}/${folder}/assets/${encodeURIComponent(id)}/info.json`, info, {
    contentTypes: ['text/plain'],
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
