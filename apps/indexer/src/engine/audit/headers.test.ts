import type { Header, RawLog } from '@invictus/chains';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { repairTimes } from './headers.ts';
import { auditRange } from './range.ts';

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const header = (number: number): Header => ({
  number,
  hash: hash(number),
  parentHash: hash(number - 1),
  timestamp: number + 100,
  logsBloom: `0x${'0'.repeat(512)}`,
});
const log: RawLog = {
  address: `0x${'ab'.repeat(20)}`,
  topics: [hash(1)],
  data: '0x',
  blockNumber: '0x2',
  blockHash: hash(2),
  transactionHash: hash(200),
  transactionIndex: '0x0',
  logIndex: '0x0',
};
const input = {
  logs: [log],
  range: { from: 1, to: 3 },
  checkpoint: { number: 10, hash: hash(10) },
  header: async (n: number) => header(n),
  concurrency: 2,
};

describe('repair headers', () => {
  it('accepts exactly the logs whose hashes match the live blocks, against a direct oracle', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.integer({ min: 1, max: 10 }), fc.boolean()), { maxLength: 30 }),
        async (entries) => {
          const logs = entries.map(([block, canonical]) => ({
            ...log,
            blockNumber: `0x${block.toString(16)}`,
            blockHash: hash(canonical ? block : block + 100),
          }));
          const result = repairTimes({ ...input, logs, range: { from: 1, to: 10 } });
          if (entries.every(([, canonical]) => canonical))
            expect(await result).toEqual(new Map(entries.map(([block]) => [block, (block + 100) * 1000])));
          else await expect(result).rejects.toThrow();
        },
      ),
    );
  });

  it('uses fresh live headers and retains their times for decoding after ring eviction', async () => {
    const read = vi.fn(input.header);
    expect(await repairTimes({ ...input, logs: [log, { ...log, logIndex: '0x1' }], header: read })).toEqual(
      new Map([[2, 102000]]),
    );
    expect(read.mock.calls).toEqual([[10], [2], [10]]);
  });

  it('rejects orphaned logs even when the audit receipt agrees with them', async () => {
    const orphan = { ...log, blockHash: hash(999) };
    const found = await auditRange({
      from: 1,
      to: 3,
      span: 3,
      receiptConcurrency: 1,
      refs: new Set(['ab'.repeat(20)]),
      stored: async () => [],
      logs: async () => [orphan],
      receiptBlock: async () => orphan.blockHash,
    });
    expect(found.repair).toEqual([orphan]);
    await expect(repairTimes({ ...input, logs: found.repair })).rejects.toThrow('live chain');
  });

  it('rejects a checkpoint that moved during header reads', async () => {
    let tips = 0;
    await expect(
      repairTimes({
        ...input,
        header: async (n) => ({ ...header(n), hash: n === 10 && tips++ > 0 ? hash(999) : hash(n) }),
      }),
    ).rejects.toThrow('checkpoint');
  });

  it('rejects logs outside the audited committed range and conflicting hashes in one block', async () => {
    await expect(repairTimes({ ...input, range: { from: 3, to: 4 } })).rejects.toThrow('range');
    await expect(repairTimes({ ...input, logs: [log, { ...log, blockHash: hash(999) }] })).rejects.toThrow('disagree');
  });

  it('fails closed when a live header is unavailable', async () => {
    await expect(
      repairTimes({
        ...input,
        header: async () => {
          throw new Error('unavailable');
        },
      }),
    ).rejects.toThrow('unavailable');
  });
});
