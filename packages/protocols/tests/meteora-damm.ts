import damm from './fixtures/meteora-damm-pools.json' with { type: 'json' };
import dammSwaps from './fixtures/meteora-damm-swaps.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Two mainnet DAMM v2 pools as `getMultipleAccounts` returned them at one slot; `expected` was read from the bytes by hand. */
export const meteoraDammPools = {
  slot: damm.slot,
  accounts: damm.accounts.map((a) => ({ key: a.key, owner: a.owner, data: bytes(a.data), expected: a.expected })),
} as const;

/**
 * Real mainnet swaps of one DAMM v2 pool, each alone between two finalized reads of the pool: the pool as
 * `getAccountInfo` returned it before the swap, the slot and the block time of the swap, what the pool's vaults moved by in the
 * transaction (the swap names a referral account), and the pool's square-root price in the read after it,
 * and the bytes of the program's `EvtSwap2` event of the transaction.
 */
export const meteoraDammSwaps = {
  pool: dammSwaps.pool,
  program: dammSwaps.program,
  swaps: dammSwaps.swaps.map((s) => ({
    signature: s.signature,
    event: bytes(s.event),
    slot: BigInt(s.txSlot),
    blockTime: BigInt(s.blockTime),
    aToB: s.aToB,
    hasReferral: s.hasReferral,
    amountIn: BigInt(s.amountIn),
    /** What the pool's output vault paid out in total: the trader's amount and the referral fee. */
    vaultOut: BigInt(s.amountOut),
    afterSqrtPrice: BigInt(s.afterSqrtPrice),
    pool: { owner: dammSwaps.program, data: bytes(s.pool) },
  })),
} as const;
