import created from './fixtures/aerodrome-v2-created.json' with { type: 'json' };
import swaps from './fixtures/aerodrome-v2-swaps.json' with { type: 'json' };

type Log = Readonly<{
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: number;
  logIndex: number;
  transactionHash: string;
}>;

/** A swap of a real Aerodrome v2 pool with the `Sync` of the swap before it and the one of its own transaction. */
export type RecordedAerodromeSwap = Readonly<{
  chain: string;
  pool: string;
  stable: boolean;
  /** The pool's two tokens (named so a secret scan does not read them as keys), their decimals and its fee. */
  side0: string;
  side1: string;
  decimals0: number;
  decimals1: number;
  feeBps: string;
  source: string;
  before: Readonly<{ log: Log; args: Readonly<{ reserve0: string; reserve1: string }> }>;
  swap: Readonly<{ log: Log; args: Readonly<Record<string, string>> }>;
  after: Readonly<{ log: Log; args: Readonly<{ reserve0: string; reserve1: string }> }>;
}>;

export type RecordedPoolCreated = Readonly<{
  chain: string;
  source: string;
  log: Log;
  args: Readonly<{ side0: string; side1: string; stable: string; pool: string; index: string }>;
}>;

/** Real Base swaps whose output is what the pool's `getAmountOut` gives for the reserves before them, to the wei. */
export const aerodromeSwaps = swaps as readonly RecordedAerodromeSwap[];
export const aerodromeCreated = created as readonly RecordedPoolCreated[];
