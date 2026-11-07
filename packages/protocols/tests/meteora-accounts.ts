import binArray from './fixtures/meteora-dlmm-binarray.json' with { type: 'json' };
import lbPair from './fixtures/meteora-dlmm-lbpair.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** A mainnet SOL-USDC `LbPair` as `getAccountInfo` returned it; `expected` was read from its bytes by hand. */
export const meteoraLbPair = { owner: lbPair.owner, data: bytes(lbPair.data), expected: lbPair.expected } as const;

/** The `BinArray` of that pool that holds its active bin, read the same way. */
export const meteoraBinArray = {
  owner: binArray.owner,
  data: bytes(binArray.data),
  expected: binArray.expected,
} as const;
