import created from './fixtures/metric-pool-created.json' with { type: 'json' };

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
  /** The identifying arguments of the event, read by hand from its topics and words; integers as decimal strings. */
  args: Readonly<Record<string, string>>;
}>;

/** Real Metric factory `PoolCreated` logs on Ethereum with the arguments read by hand from their words. */
export const metricPoolCreated = created as readonly RecordedMetricLog[];
