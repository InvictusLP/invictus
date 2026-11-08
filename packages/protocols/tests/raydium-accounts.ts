import cpmm from './fixtures/raydium-cpmm-accounts.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const [pool, config, vault0, vault1] = cpmm.accounts.map((a) => ({ owner: a.owner, data: bytes(a.data) }));
if (!pool || !config || !vault0 || !vault1) throw new Error('raydium-cpmm-accounts.json is incomplete');

/** A real Raydium CPMM pool, its config and its two vaults, read in one `getMultipleAccounts` at one slot. */
export const raydiumCpmm = { slot: cpmm.slot, pool, config, vault0, vault1, expected: cpmm.expected } as const;
