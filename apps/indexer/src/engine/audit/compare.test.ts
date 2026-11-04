import type { RawLog } from '@invictus/chains';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compareRange, identityOf, type StoredEvent } from './compare.ts';

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const stored = (block: number, logIndex: number, tx = block): StoredEvent => ({
  blockHash: hash(block),
  logIndex,
  txHash: hash(1000 + tx),
});
const log = (block: number, logIndex: number, tx = block): RawLog => ({
  address: `0x${'a'.repeat(40)}`,
  topics: [hash(1)],
  data: '0x',
  blockNumber: `0x${block.toString(16)}`,
  blockHash: hash(block),
  transactionHash: hash(1000 + tx),
  transactionIndex: '0x0',
  logIndex: `0x${logIndex.toString(16)}`,
});

/** Receipts from a table of transaction → block. */
const receipts = (table: Record<number, number | undefined>) => async (tx: string) => {
  const block = table[Number(BigInt(tx)) - 1000];
  return block === undefined ? undefined : hash(block);
};

describe('compareRange', () => {
  it('finds nothing when both sides agree', async () => {
    const result = await compareRange({
      ours: [stored(1, 0), stored(2, 3)],
      theirs: [log(2, 3), log(1, 0)],
      receiptBlock: receipts({}),
      concurrency: 2,
    });
    expect(result).toEqual({ repair: [], remove: [], unsettled: 0 });
  });

  it('repairs a log we lack when its receipt is in the block the log names', async () => {
    const result = await compareRange({
      ours: [stored(1, 0)],
      theirs: [log(1, 0), log(2, 1)],
      receiptBlock: receipts({ 2: 2 }),
      concurrency: 2,
    });
    expect(result.repair).toEqual([log(2, 1)]);
  });

  it('does not repair from a log whose receipt is in another block or missing', async () => {
    const result = await compareRange({
      ours: [],
      theirs: [log(2, 1), log(3, 0)],
      receiptBlock: receipts({ 2: 9 }),
      concurrency: 2,
    });
    expect(result).toEqual({ repair: [], remove: [], unsettled: 2 });
  });

  it('removes a stored event only when the receipt shows the transaction in another block', async () => {
    const result = await compareRange({
      ours: [stored(1, 0), stored(2, 0), stored(3, 0)],
      theirs: [],
      receiptBlock: receipts({ 1: 7, 2: 2 }),
      concurrency: 2,
    });
    expect(result.remove).toEqual([stored(1, 0)]);
    expect(result.unsettled).toBe(2);
  });

  it('asks one receipt per transaction', async () => {
    const asked: string[] = [];
    await compareRange({
      ours: [stored(1, 0, 5), stored(1, 1, 5)],
      theirs: [],
      receiptBlock: async (tx) => {
        asked.push(tx);
        return hash(9);
      },
      concurrency: 8,
    });
    expect(asked).toHaveLength(1);
  });

  it('equals the set differences of a naive oracle when every receipt settles', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 0, max: 5 })), { maxLength: 40 }),
        fc.uniqueArray(fc.tuple(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 0, max: 5 })), { maxLength: 40 }),
        async (a, b) => {
          // Their logs sit in the block they name; our extra events sit in no block of ours.
          const result = await compareRange({
            ours: a.map(([block, index]) => stored(block, index)),
            theirs: b.map(([block, index]) => log(block, index)),
            receiptBlock: async (tx) => {
              const block = Number(BigInt(tx)) - 1000;
              return hash(a.some(([x]) => x === block) && !b.some(([x]) => x === block) ? block + 100 : block);
            },
            concurrency: 3,
          });
          const ours = new Set(a.map(([x, i]) => identityOf(hash(x), i)));
          const theirs = new Set(b.map(([x, i]) => identityOf(hash(x), i)));
          expect(new Set(result.repair.map((l) => identityOf(l.blockHash, Number(BigInt(l.logIndex)))))).toEqual(
            new Set([...theirs].filter((id) => !ours.has(id))),
          );
          const gone = a.filter(([x, i]) => !theirs.has(identityOf(hash(x), i)) && !b.some(([y]) => y === x));
          expect(new Set(result.remove.map((e) => identityOf(e.blockHash, e.logIndex)))).toEqual(
            new Set(gone.map(([x, i]) => identityOf(hash(x), i))),
          );
        },
      ),
    );
  });
});
