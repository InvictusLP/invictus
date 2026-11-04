import { createHeaderRing, getLogs, readHead, readHeaderAt, type Transport } from '@invictus/chains';
import { z } from 'zod';
import type { RangeAudit } from '../../audit/range.ts';
import { headersOf } from './headers.ts';

const receipt = z.object({ blockHash: z.string().regex(/^0x[0-9a-f]{64}$/i) }).nullable();

/**
 * What the audit reads from another operator: the logs of a block range with their headers (the answer is checked
 * against them) and the block a transaction's receipt names. Reads go through the backfill channel, which uses the paid
 * tiers only, so the audit never competes with the live path for a free endpoint. `span` is the widest range asked and `headerConcurrency` the header reads in flight at once.
 */
export function auditReads(
  transport: Transport,
  topics: readonly string[],
  span: number,
  headerConcurrency: number,
): Pick<RangeAudit, 'logs' | 'receiptBlock'> & Readonly<{ head: () => Promise<number> }> {
  const ring = createHeaderRing(Math.max(span, 8) * 2);
  return {
    head: async () => (await readHead(transport, 'backfill', ring)).number,
    logs: async (from, to) => {
      await headersOf({ from, to }, ring, (n) => readHeaderAt(transport, 'backfill', n, ring), headerConcurrency);
      return getLogs(transport, 'backfill', { fromBlock: from, toBlock: to, topics }, ring);
    },
    receiptBlock: async (txHash) => {
      const answer = await transport.call({
        channel: 'backfill',
        methodClass: 'state',
        method: 'eth_getTransactionReceipt',
        params: [txHash],
      });
      return receipt.parse(answer)?.blockHash;
    },
  };
}
