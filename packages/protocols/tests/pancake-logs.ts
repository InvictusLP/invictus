import infinityBin from './fixtures/pancake-infinity-bin-logs.json' with { type: 'json' };
import infinityCl from './fixtures/pancake-infinity-cl-logs.json' with { type: 'json' };
import logs from './fixtures/pancake-v3-logs.json' with { type: 'json' };

export type RecordedPancakeLog = Readonly<{
  chain: string;
  variant: 'v3' | 'infinity-cl' | 'infinity-bin';
  event: string;
  source: string;
  log: Readonly<{
    address: string;
    topics: readonly string[];
    data: string;
    blockNumber: number;
    logIndex: number;
    transactionHash: string;
  }>;
  /** The event arguments with every integer as a decimal string; `side0` and `side1` are the two tokens of a created pool. */
  args: Readonly<Record<string, string | number | readonly string[]>>;
}>;

/** Real PancakeSwap logs with the arguments read by hand from their words, on the three chains of the v3 factory. */
export const pancakeLogs = logs as readonly RecordedPancakeLog[];

/** Real PancakeSwap Infinity CL pool manager logs with the arguments read by hand from their words. */
export const pancakeInfinityClLogs = infinityCl as readonly RecordedPancakeLog[];

/** Real PancakeSwap Infinity Bin pool manager logs with the arguments read by hand from their words. */
export const pancakeInfinityBinLogs = infinityBin as readonly RecordedPancakeLog[];
