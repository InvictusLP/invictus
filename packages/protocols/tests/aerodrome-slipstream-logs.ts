import logs from './fixtures/aerodrome-slipstream-logs.json' with { type: 'json' };

export type RecordedSlipstreamLog = Readonly<{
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

/** Real Slipstream logs on Base with the arguments read by hand from their words. */
export const slipstreamLogs = logs as readonly RecordedSlipstreamLog[];
