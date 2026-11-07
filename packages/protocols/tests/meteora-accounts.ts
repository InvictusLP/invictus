import lbPair from './fixtures/meteora-dlmm-lbpair.json' with { type: 'json' };

/** A mainnet SOL-USDC `LbPair` as `getAccountInfo` returned it; `expected` was read from its bytes by hand. */
export const meteoraLbPair = {
  owner: lbPair.owner,
  data: Uint8Array.from(atob(lbPair.data), (c) => c.charCodeAt(0)),
  expected: lbPair.expected,
} as const;
