import type { RawLog } from '@invictus/chains';
import { describe, expect, it } from 'vitest';
import type { StoredEvent } from './compare.ts';
import { auditRange } from './range.ts';

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const POOL = `0x${'ab'.repeat(20)}`;
const refs = new Set(['ab'.repeat(20)]);
const log = (block: number, logIndex: number, address = POOL): RawLog => ({
  address,
  topics: [hash(1)],
  data: '0x',
  blockNumber: `0x${block.toString(16)}`,
  blockHash: hash(block),
  transactionHash: hash(1000 + block),
  transactionIndex: '0x0',
  logIndex: `0x${logIndex.toString(16)}`,
});
const event = (block: number, logIndex: number): StoredEvent => ({
  blockHash: hash(block),
  logIndex,
  txHash: hash(1000 + block),
});

describe('auditRange', () => {
  it('reads both sides in spans, ignores logs of pools we do not follow and reports each difference once', async () => {
    const asked: [number, number][] = [];
    const report = await auditRange({
      from: 1,
      to: 10,
      span: 4,
      receiptConcurrency: 2,
      refs,
      stored: async (from, to) =>
        [event(2, 0), event(9, 0)].filter(
          (e) => Number(BigInt(e.blockHash)) >= from && Number(BigInt(e.blockHash)) <= to,
        ),
      logs: async (from, to) => {
        asked.push([from, to]);
        return [log(2, 0), log(5, 1), log(6, 0, `0x${'cd'.repeat(20)}`)].filter((l) => {
          const block = Number(BigInt(l.blockNumber));
          return block >= from && block <= to;
        });
      },
      receiptBlock: async (tx) => (tx === hash(1005) ? hash(5) : hash(Number(BigInt(tx)) - 1000 + 50)),
    });
    expect(asked).toEqual([
      [1, 4],
      [5, 8],
      [9, 10],
    ]);
    expect(report.repair).toEqual([log(5, 1)]);
    expect(report.remove).toEqual([event(9, 0)]);
    expect(report).toMatchObject({ unsettled: 0, compared: { stored: 2, logs: 2 } });
  });

  it('refuses a span that is not a positive integer', async () => {
    await expect(
      auditRange({
        from: 1,
        to: 2,
        span: 0,
        receiptConcurrency: 1,
        refs,
        stored: async () => [],
        logs: async () => [],
        receiptBlock: async () => undefined,
      }),
    ).rejects.toThrow(RangeError);
  });
});
