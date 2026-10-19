// ADR-0084: every chain is named by its CAIP-2 id.
import type { Brand } from './brand.ts';

export type ChainId = Brand<string, 'ChainId'>;

const CAIP2 = /^([-a-z0-9]{3,8}):([-_a-zA-Z0-9]{1,32})$/;

/** Checks a CAIP-2 chain id, such as `eip155:4663`. */
export function parseChainId(text: string): ChainId {
  if (!CAIP2.test(text)) throw new SyntaxError(`not a CAIP-2 chain id: ${JSON.stringify(text)}`);
  return text as ChainId;
}

/** The namespace of a chain id: `eip155` or `solana`. */
export function chainNamespace(chain: ChainId): string {
  return chain.slice(0, chain.indexOf(':'));
}

/** The supported chains (ADR-0084). A chain enters only after its probe passes. */
export const CHAINS = {
  ethereum: parseChainId('eip155:1'),
  bsc: parseChainId('eip155:56'),
  base: parseChainId('eip155:8453'),
  robinhood: parseChainId('eip155:4663'),
  arc: parseChainId('eip155:5042'),
  hyperevm: parseChainId('eip155:999'),
  solana: parseChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
} as const;
