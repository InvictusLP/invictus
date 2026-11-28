import logs from './fixtures/metric-logs.json' with { type: 'json' };

export type RecordedMetricLog = Readonly<{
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
  /** The event arguments read by hand: integers as decimal strings, packed words as hex, lists comma-joined. */
  args: Readonly<Record<string, string>>;
}>;

/** Real Metric logs on Ethereum, BSC and Robinhood with the arguments read by hand from their words. */
export const metricLogs = logs as readonly RecordedMetricLog[];
