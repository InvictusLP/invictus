import binArray from './fixtures/meteora-dlmm-binarray.json' with { type: 'json' };
import extensions from './fixtures/meteora-dlmm-bitmap-extensions.json' with { type: 'json' };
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

/**
 * Two mainnet `BinArrayBitmapExtension` accounts with set bits, one on the negative side and one on the positive. Each
 * lists arrays that were derived from their indexes and found on mainnet (see `source`).
 */
export const meteoraBitmapExtensions = {
  owner: extensions.program,
  extensions: extensions.extensions.map((e) => ({ ...e, data: bytes(e.data) })),
} as const;
