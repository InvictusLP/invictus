import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type AuditRange, createAuditQueue } from './queue.ts';

const range = (from: number, to: number, mode = 'range'): AuditRange => ({ from, to, mode });
const due = { auditorHead: 1_000_000, lag: 3, span: 1000 };

describe('createAuditQueue', () => {
  it('takes the longest contiguous prefix of one read mode within the span and the auditor head', () => {
    const queue = createAuditQueue(10);
    for (const r of [range(1, 10), range(11, 20), range(21, 30, 'hash'), range(31, 40)]) queue.push(r);
    expect(queue.take(due)).toEqual(range(1, 20));
    expect(queue.take(due)).toEqual(range(21, 30, 'hash'));
    expect(queue.take(due)).toEqual(range(31, 40));
    expect(queue.take(due)).toBeNull();
  });

  it('stops at a gap, at the span and before a range the auditor has not reached by its lag', () => {
    const queue = createAuditQueue(10);
    for (const r of [range(1, 10), range(11, 20), range(25, 30)]) queue.push(r);
    expect(queue.take({ ...due, span: 15 })).toEqual(range(1, 10));
    expect(queue.take({ ...due, span: 15 })).toEqual(range(11, 20));
    expect(queue.take({ auditorHead: 32, lag: 3, span: 15 })).toBeNull();
    expect(queue.take({ auditorHead: 33, lag: 3, span: 15 })).toEqual(range(25, 30));
  });

  it('hands a first range wider than the span out a span at a time', () => {
    const queue = createAuditQueue(10);
    queue.push(range(1, 2500));
    expect(queue.take(due)).toEqual(range(1, 1000));
    expect(queue.take(due)).toEqual(range(1001, 2000));
    expect(queue.take(due)).toEqual(range(2001, 2500));
    expect(queue.take(due)).toBeNull();
  });

  it('moves the oldest to the re-check when full, counts it and returns it', () => {
    const queue = createAuditQueue(2);
    expect(queue.push(range(1, 10))).toBeUndefined();
    expect(queue.push(range(11, 20))).toBeUndefined();
    expect(queue.push(range(21, 30))).toEqual(range(1, 10));
    expect(queue.push(range(31, 40))).toEqual(range(11, 20));
    expect([queue.size(), queue.recheckSize(), queue.moved()]).toEqual([2, 1, 2]);
    expect(queue.takeRecheck(1000)).toEqual(range(1, 20));
    expect(queue.takeRecheck(1000)).toBeNull();
  });

  it('hands the re-check out in slices of at most the span', () => {
    const queue = createAuditQueue(1);
    queue.push(range(1, 100));
    queue.push(range(101, 200));
    expect(queue.takeRecheck(60)).toEqual(range(1, 60));
    expect(queue.takeRecheck(60)).toEqual(range(61, 100));
  });

  it('D3: stays within its capacity however many ranges are flushed, and loses no block', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 400 }),
        fc.boolean(),
        (capacity, count, alternate) => {
          const queue = createAuditQueue(capacity);
          for (let i = 0; i < count; i++)
            queue.push(range(i * 10 + 1, i * 10 + 10, alternate && i % 2 === 0 ? 'hash' : 'range'));
          expect(queue.size()).toBeLessThanOrEqual(capacity);
          expect(queue.recheckSize()).toBeLessThanOrEqual(capacity);
          // Every flushed block is still waiting in one of the two lists.
          const covered = new Set<number>();
          for (let r = queue.takeRecheck(1_000_000); r !== null; r = queue.takeRecheck(1_000_000))
            for (let b = r.from; b <= r.to; b++) covered.add(b);
          for (
            let r = queue.take({ auditorHead: 1e9, lag: 0, span: 1_000_000 });
            r !== null;
            r = queue.take({ auditorHead: 1e9, lag: 0, span: 1_000_000 })
          )
            for (let b = r.from; b <= r.to; b++) covered.add(b);
          for (let b = 1; b <= count * 10; b++) expect(covered.has(b)).toBe(true);
        },
      ),
    );
  });

  it('puts a range back in the re-check in order, within the capacity', () => {
    const queue = createAuditQueue(2);
    queue.restore(range(50, 60));
    queue.restore(range(10, 20));
    expect(queue.takeRecheck(1000)).toEqual(range(10, 20));
    queue.restore(range(1, 5));
    queue.restore(range(70, 80));
    expect(queue.recheckSize()).toBeLessThanOrEqual(2);
    expect(queue.takeRecheck(1000)).toEqual(range(1, 60));
  });

  it('names the first block of the oldest range still owed, waiting or in the re-check', () => {
    const queue = createAuditQueue(3);
    expect(queue.oldest()).toBeUndefined();
    queue.restore(range(50, 60));
    queue.restore(range(10, 20));
    expect(queue.oldest()).toBe(10);
    queue.takeRecheck(1000);
    expect(queue.oldest()).toBe(50);
    queue.push(range(70, 80));
    expect(queue.oldest()).toBe(50);
    queue.takeRecheck(1000);
    expect(queue.oldest()).toBe(70);
  });

  it('tracks the oldest waiting block through lag, partial reads and overflow', () => {
    const queue = createAuditQueue(2);
    expect(queue.oldest()).toBeUndefined();
    queue.push(range(1, 100));
    expect(queue.take({ auditorHead: 100, lag: 3, span: 20 })).toBeNull();
    expect(queue.oldest()).toBe(1);
    expect(queue.take({ ...due, span: 20 })).toEqual(range(1, 20));
    expect(queue.oldest()).toBe(21);
    queue.push(range(101, 110));
    queue.push(range(111, 120));
    expect(queue.oldest()).toBe(21);
    expect(queue.takeRecheck(1000)).toEqual(range(21, 100));
    expect(queue.oldest()).toBe(101);
    queue.take(due);
    expect(queue.oldest()).toBeUndefined();
  });

  it('rejects a capacity that is not a positive integer', () => {
    expect(() => createAuditQueue(0)).toThrow(RangeError);
  });
});
