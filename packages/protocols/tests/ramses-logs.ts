import logs from './fixtures/ramses-v3-logs.json' with { type: 'json' };

export type RecordedRamsesLog = Readonly<{
  chain: string;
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
  args: Readonly<Record<string, string>>;
}>;

/** Real Ramses v3 logs on Robinhood with the arguments read by hand from their words. */
export const ramsesLogs = logs as readonly RecordedRamsesLog[];
