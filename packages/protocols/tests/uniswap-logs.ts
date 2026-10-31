import logs from './fixtures/uniswap-logs.json' with { type: 'json' };

export type RecordedLog = Readonly<{
  chain: string;
  variant: 'v3' | 'v4';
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
  /** The pool's sqrt price before this swap, recorded where a test needs the direction the swap moved it. */
  previousSqrtPriceX96?: string;
  /** The event arguments with every integer as a decimal string, as stored. */
  args: Readonly<Record<string, string | number>>;
}>;

/** Real logs with their expected arguments: stored end-to-end rows (Base) and hand-read logs (Robinhood). */
export const uniswapLogs = logs as readonly RecordedLog[];
