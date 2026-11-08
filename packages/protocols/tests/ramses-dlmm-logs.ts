import logs from './fixtures/ramses-dlmm-logs.json' with { type: 'json' };

export type RecordedDlmmLog = Readonly<{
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

/** Real Ramses DLMM logs on Robinhood with the arguments read by hand from their words. */
export const dlmmLogs = logs as readonly RecordedDlmmLog[];
