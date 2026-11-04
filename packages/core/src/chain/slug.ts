import { type ChainId, createChainId } from './identity.ts';

/**
 * The seven chains by the lowercase slug the public API and its links use. Inside, a chain is its CAIP-2 id; this is
 * the one place where the two meet.
 */
const CHAIN_IDS = {
  solana: createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
  ethereum: createChainId('eip155:1'),
  base: createChainId('eip155:8453'),
  robinhood: createChainId('eip155:4663'),
  bsc: createChainId('eip155:56'),
  arc: createChainId('eip155:5042'),
  hyperevm: createChainId('eip155:999'),
} as const;

export type ChainSlug = keyof typeof CHAIN_IDS;

export const CHAIN_SLUGS = Object.keys(CHAIN_IDS) as [ChainSlug, ...ChainSlug[]];

const SLUGS = new Map<string, ChainSlug>(CHAIN_SLUGS.map((slug) => [CHAIN_IDS[slug], slug]));

/** The CAIP-2 id of the chain with this slug. */
export const chainIdOf = (slug: ChainSlug): ChainId => CHAIN_IDS[slug];

/** The slug of the chain with this CAIP-2 id, or undefined when INVICTUS does not serve it. */
export const slugOf = (chain: string): ChainSlug | undefined => SLUGS.get(chain);
