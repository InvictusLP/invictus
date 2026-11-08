import cpmmSwaps from './fixtures/raydium-cpmm-swaps.json' with { type: 'json' };

/**
 * `SwapEvent`s of real mainnet swaps of the CPMM pool in `raydiumCpmm`, from the transaction logs: the reserves the
 * program swapped against, what it took, paid and charged. Decoded from the event bytes by hand.
 */
export const raydiumCpmmSwaps = cpmmSwaps;
