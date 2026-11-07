import { createHeaderRing, getLogsWithHeaders, readHead, readHeaderAt, type Transport } from '@invictus/chains';
import type { ChainLogs } from './jobs/pool-history/logs.ts';

/** How a process reads one chain's logs to replay a pool: on the backfill channel, which only the paid tiers serve. */
export function chainLogs(transport: Transport, headerConcurrency: () => number): ChainLogs {
  const ring = createHeaderRing(256);
  const headerAt = (block: number) => readHeaderAt(transport, 'backfill', block, ring);
  return {
    head: () => readHead(transport, 'backfill', ring),
    headerAt,
    logs: ({ fromBlock, toBlock, address, topic0 }) =>
      getLogsWithHeaders(
        transport,
        'backfill',
        { fromBlock, toBlock, address: [address], topics: [topic0] },
        ring,
        headerAt,
        headerConcurrency(),
      ),
  };
}
