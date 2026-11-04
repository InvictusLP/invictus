import type { RawLog } from '@invictus/chains';
import { compareRange, inScope, type RangeDifference, type StoredEvent } from './compare.ts';

export type RangeAudit = Readonly<{
  from: number;
  to: number;
  /** The widest span read from either side at once. */
  span: number;
  receiptConcurrency: number;
  /** Pool references we follow, lowercase hex without `0x`. */
  refs: ReadonlySet<string>;
  /** Our stored events of a block range. */
  stored: (from: number, to: number) => Promise<readonly StoredEvent[]>;
  /** The other operator's logs of a block range, for the events we store. */
  logs: (from: number, to: number) => Promise<readonly RawLog[]>;
  receiptBlock: (txHash: string) => Promise<string | undefined>;
}>;

export type RangeReport = RangeDifference & Readonly<{ compared: { stored: number; logs: number } }>;

/**
 * Compares a block range of stored events with another operator's answer, `span` blocks at a time so neither side is
 * read whole; the differences of all spans are returned together. Reads nothing twice and writes nothing: the caller
 * repairs through the flush.
 */
export async function auditRange(audit: RangeAudit): Promise<RangeReport> {
  const { from, to, span } = audit;
  if (!Number.isSafeInteger(span) || span < 1) throw new RangeError('span must be a positive integer');
  const repair: RawLog[] = [];
  const remove: StoredEvent[] = [];
  let unsettled = 0;
  const compared = { stored: 0, logs: 0 };
  for (let start = from; start <= to; start += span) {
    const end = Math.min(to, start + span - 1);
    const [ours, answered] = await Promise.all([audit.stored(start, end), audit.logs(start, end)]);
    const theirs = answered.filter((log) => inScope(log, audit.refs));
    compared.stored += ours.length;
    compared.logs += theirs.length;
    const difference = await compareRange({
      ours,
      theirs,
      receiptBlock: audit.receiptBlock,
      concurrency: audit.receiptConcurrency,
    });
    repair.push(...difference.repair);
    remove.push(...difference.remove);
    unsettled += difference.unsettled;
  }
  return { repair, remove, unsettled, compared };
}
