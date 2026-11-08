import swaps from './fixtures/meteora-dlmm-swaps.json' with { type: 'json' };

/**
 * `Swap2Evt` events of real mainnet swaps that stayed inside one bin, as the program emitted them: the amounts, the
 * fee rate it charged and its fee split, decoded from the transaction's event data by hand. Both directions, on the
 * pools `HTvjzsfX…` (bin step 1) and `BGm1tav5…` (bin step 10, the pool of `meteoraLbPair`); each swap is the only one
 * on its pool in its transaction. No recorded swap took its fee on the output.
 */
export const meteoraSwaps = swaps;
