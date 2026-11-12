import { createHeaderRing, getLogs, readHead, readHeaderAt, type Transport } from '@invictus/chains';
import { z } from 'zod';
import type { RangeAudit } from '../../audit/range.ts';
import { MAX_AUDIT_SPAN } from '../../audit/settings.ts';
import { headersOf } from './headers.ts';

const receipt = z.object({ blockHash: z.string().regex(/^0x[0-9a-f]{64}$/i) }).nullable();

/**
 * What the audit reads from another operator: the logs of a block range with their headers (the answer is checked
 * against them) and the block a transaction's receipt names. Reads go through the backfill channel, which uses the paid
 * tiers only, so the audit never competes with the live path for a free endpoint. The settings are read on every call; the ring holds a range of the widest span a setting may name.
 */
export function auditReads(
  transport: Transport,
  topics: readonly string[],
  settings: () => Readonly<{ span: number; headerConcurrency: number }>,
): Pick<RangeAudit, 'logs' | 'receiptBlock'> & Readonly<{ head: () => Promise<number> }> {
  const ring = createHeaderRing(MAX_AUDIT_SPAN * 2);
  return {
    head: async () => (await readHead(transport, 'backfill', ring)).number,
    logs: async (from, to) => {
      // A retry can follow a live reorg: never reuse the other operator's old fork headers.
      ring.forgetFrom(from);
      await headersOf(
        { from, to },
        ring,
        (n) => readHeaderAt(transport, 'backfill', n, ring),
        settings().headerConcurrency,
      );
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
