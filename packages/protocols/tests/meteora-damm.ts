import damm from './fixtures/meteora-damm-pools.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Two mainnet DAMM v2 pools as `getMultipleAccounts` returned them at one slot; `expected` was read from the bytes by hand. */
export const meteoraDammPools = {
  slot: damm.slot,
  accounts: damm.accounts.map((a) => ({ key: a.key, owner: a.owner, data: bytes(a.data), expected: a.expected })),
} as const;
