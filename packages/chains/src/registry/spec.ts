import type { EvmChainId } from '@invictus/core';
import type { tiers } from '../transport/tiers.ts';

/** What the transport needs to know of one chain; the indexer's own follow and finality rules live with it. */
export type ChainSpec = {
  readonly id: EvmChainId;
  /** Upper-case name used in environment variables: `RPC_<SLUG>_<TIER>`. */
  readonly slug: string;
  readonly blockMs: number;
};

/** The environment variable that holds the URL of the `tier` endpoint of `spec`. */
export const endpointVariable = (spec: ChainSpec, tier: (typeof tiers)[number]): string =>
  `RPC_${spec.slug}_${tier.toUpperCase()}`;
