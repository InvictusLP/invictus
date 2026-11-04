import type { RawLog } from '@invictus/chains';

/** A stored row, by what identifies its event on a chain with log indexes. */
export type StoredEvent = Readonly<{ blockHash: string; logIndex: number; txHash: string }>;

export const identityOf = (blockHash: string, logIndex: number): string => `${blockHash.toLowerCase()}:${logIndex}`;

export type RangeDifference = Readonly<{
  /** Logs the other operator has and we lack, whose receipt puts them in the block they name: store them. */
  repair: readonly RawLog[];
  /** Stored events the other operator lacks, whose receipt puts the transaction in another block: delete them. */
  remove: readonly StoredEvent[];
  /** Differences a receipt did not settle (no receipt, or it agrees with the side the other operator disputes). */
  unsettled: number;
}>;

/**
 * Compares the events of a flushed range with another operator's logs for the same range, in scope on both sides.
 * Every difference is checked against the block the transaction's receipt names before anything changes: a log we lack
 * is repaired only when its receipt is in the block the log names, a stored event is removed only when its receipt is in
 * another block. Reads each side once (O(L)) and one receipt per difference, `concurrency` at a time.
 */
export async function compareRange(input: {
  ours: Iterable<StoredEvent>;
  theirs: Iterable<RawLog>;
  /** The block hash of the transaction's receipt; undefined when the operator has none. */
  receiptBlock: (txHash: string) => Promise<string | undefined>;
  concurrency: number;
}): Promise<RangeDifference> {
  const ours = new Map<string, StoredEvent>();
  for (const event of input.ours) ours.set(identityOf(event.blockHash, event.logIndex), event);
  const theirs = new Map<string, RawLog>();
  for (const log of input.theirs) theirs.set(identityOf(log.blockHash, Number(BigInt(log.logIndex))), log);

  const lacking = [...theirs].filter(([id]) => !ours.has(id)).map(([, log]) => log);
  const surplus = [...ours].filter(([id]) => !theirs.has(id)).map(([, event]) => event);

  const receipts = new Map<string, Promise<string | undefined>>();
  const blockOf = (txHash: string) => {
    const held = receipts.get(txHash.toLowerCase());
    if (held !== undefined) return held;
    const asked = input.receiptBlock(txHash);
    receipts.set(txHash.toLowerCase(), asked);
    return asked;
  };
  const settle = async <T extends RawLog | StoredEvent>(
    items: readonly T[],
    settles: (item: T, block: string | undefined) => boolean,
  ) => {
    const kept: T[] = [];
    for (let i = 0; i < items.length; i += input.concurrency) {
      const part = items.slice(i, i + input.concurrency);
      const blocks = await Promise.all(part.map((item) => blockOf(txOf(item))));
      part.forEach((item, k) => {
        if (settles(item, blocks[k])) kept.push(item);
      });
    }
    return kept;
  };
  const txOf = (item: RawLog | StoredEvent): string => ('transactionHash' in item ? item.transactionHash : item.txHash);

  const repair = await settle(lacking, (log, block) => block?.toLowerCase() === log.blockHash.toLowerCase());
  const remove = await settle(
    surplus,
    (event, block) => block !== undefined && block.toLowerCase() !== event.blockHash.toLowerCase(),
  );
  return { repair, remove, unsettled: lacking.length - repair.length + (surplus.length - remove.length) };
}

/**
 * Whether a log belongs to a pool we follow: a contract pool is the emitter, a singleton pool is the id in the first
 * indexed topic. `refs` holds the pools' references as lowercase hex without `0x`.
 */
export const inScope = (log: RawLog, refs: ReadonlySet<string>): boolean =>
  refs.has(log.address.slice(2).toLowerCase()) || refs.has((log.topics[1] ?? '').slice(2).toLowerCase());
