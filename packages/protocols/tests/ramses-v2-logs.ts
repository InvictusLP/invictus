import type { RecordedAerodromeSwap } from './aerodrome-logs.ts';
import created from './fixtures/ramses-v2-created.json' with { type: 'json' };
import swaps from './fixtures/ramses-v2-swaps.json' with { type: 'json' };

/** A real Ramses v2 swap with the `Sync` before it and the one of its own transaction; its fee is `feePpm`, in parts per million. */
export type RecordedRamsesSwap = Omit<RecordedAerodromeSwap, 'feeBps'> & Readonly<{ feePpm: string }>;

export type RecordedRamsesPairCreated = Readonly<{
  chain: string;
  source: string;
  log: RecordedRamsesSwap['swap']['log'];
  args: Readonly<{ side0: string; side1: string; pair: string; index: string }>;
}>;

/** Real HyperEVM swaps whose output is what the pair's `getAmountOut` gives for the reserves before them, to the wei. */
export const ramsesSwaps = swaps as readonly RecordedRamsesSwap[];
export const ramsesCreated = created as readonly RecordedRamsesPairCreated[];
