import clmmExtension from './fixtures/raydium-clmm-bitmap-extension.json' with { type: 'json' };
import clmm from './fixtures/raydium-clmm-pool.json' with { type: 'json' };
import cpmm from './fixtures/raydium-cpmm-accounts.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const [pool, config, vault0, vault1] = cpmm.accounts.map((a) => ({ owner: a.owner, data: bytes(a.data) }));
if (!pool || !config || !vault0 || !vault1) throw new Error('raydium-cpmm-accounts.json is incomplete');

/** A real Raydium CPMM pool, its config and its two vaults, read in one `getMultipleAccounts` at one slot. */
export const raydiumCpmm = {
  key: cpmm.pool,
  slot: cpmm.slot,
  pool,
  config,
  vault0,
  vault1,
  expected: cpmm.expected,
} as const;

/** A real Raydium CLMM pool (SOL-USDC) as `getMultipleAccounts` returned it; `expected` was read from its bytes by hand. */
export const raydiumClmmPool = {
  owner: clmm.owner,
  data: bytes(clmm.data),
  expected: clmm.expected,
} as const;

/** The real bitmap extension account of the CLMM pool above, with the pool's key. */
export const raydiumClmmExtension = {
  pool: clmmExtension.pool,
  account: { owner: clmmExtension.owner, data: bytes(clmmExtension.data) },
} as const;
