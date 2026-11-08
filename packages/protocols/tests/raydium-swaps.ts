import clmmSwaps from './fixtures/raydium-clmm-swaps.json' with { type: 'json' };
import cpmmSwaps from './fixtures/raydium-cpmm-swaps.json' with { type: 'json' };

/**
 * `SwapEvent`s of real mainnet swaps of the CPMM pool in `raydiumCpmm`, from the transaction logs: the reserves the
 * program swapped against, what it took, paid and charged. Decoded from the event bytes by hand. Both directions: a
 * token 1 input takes the creator fee from the output, a token 0 (SOL) input takes it from the input.
 */
export const raydiumCpmmSwaps = cpmmSwaps;

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const clmm = clmmSwaps;

/**
 * Real mainnet swaps of one Raydium CLMM pool (SOL-USDC, tick spacing 1), each alone between two finalized reads of
 * the pool: the pool and tick arrays as `getMultipleAccounts` returned them before the swap, the amounts the vaults
 * moved by in the transaction, and the pool's price, tick and liquidity in the read after it,
 * and the program's `SwapEvent` bytes of the transaction.
 */
export const raydiumClmmSwaps = {
  program: clmm.program,
  pool: clmm.pool,
  config: { owner: clmm.program, data: bytes(clmm.config.data) },
  swaps: clmm.swaps.map((s) => ({
    signature: s.signature,
    event: bytes(s.event),
    zeroForOne: s.zeroForOne,
    amountIn: BigInt(s.amountIn),
    amountOut: BigInt(s.amountOut),
    pool: { owner: clmm.program, data: bytes(s.pool) },
    tickArrays: s.tickArrays.map((i) => ({ owner: clmm.program, data: bytes(clmm.tickArrays[i]?.data ?? '') })),
    after: {
      sqrtPriceX64: BigInt(s.after.sqrtPriceX64),
      tickCurrent: s.after.tickCurrent,
      liquidity: BigInt(s.after.liquidity),
    },
  })),
} as const;
