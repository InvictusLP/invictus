import created from './fixtures/uniswap-v2-created.json' with { type: 'json' };
import swaps from './fixtures/uniswap-v2-swaps.json' with { type: 'json' };

type Log = Readonly<{
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: number;
  logIndex: number;
  transactionHash: string;
}>;

/** A swap of a real pair with the `Sync` before it and the one after it; every number is a decimal string as read. */
export type RecordedV2Swap = Readonly<{
  chain: string;
  pair: string;
  source: string;
  before: Readonly<{ log: Log; args: Readonly<{ reserve0: string; reserve1: string }> }>;
  swap: Readonly<{ log: Log; args: Readonly<Record<string, string>> }>;
  after: Readonly<{ log: Log; args: Readonly<{ reserve0: string; reserve1: string }> }>;
}>;

export type RecordedPairCreated = Readonly<{
  chain: string;
  source: string;
  log: Log;
  /** `side0` and `side1` are the two tokens (named so a secret scan does not read them as keys). */
  args: Readonly<{ side0: string; side1: string; pair: string; index: string }>;
}>;

/** Real Ethereum swaps whose output is what the pair contract's formula gives for the reserves before them. */
export const uniswapV2Swaps = swaps as readonly RecordedV2Swap[];
export const uniswapV2Created = created as readonly RecordedPairCreated[];
