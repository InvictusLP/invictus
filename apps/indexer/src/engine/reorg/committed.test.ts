import { describe, expect, it } from 'vitest';
import { createCommitted } from './committed.ts';

describe('createCommitted', () => {
  it('lists the committed blocks highest first', () => {
    const committed = createCommitted(10);
    committed.record(5, 'a');
    committed.record(7, 'b');
    expect(committed.newestFirst()).toEqual([
      { height: 7, hash: 'b' },
      { height: 5, hash: 'a' },
    ]);
  });

  it('drops a block more than the fork bound below the newest and keeps the one exactly at the bound', () => {
    const committed = createCommitted(4);
    for (const height of [1, 2, 6, 9]) committed.record(height, `h${height}`);
    expect(committed.newestFirst().map((block) => block.height)).toEqual([9, 6]);
    committed.record(10, 'h10');
    expect(committed.newestFirst().map((block) => block.height)).toEqual([10, 9, 6]);
  });

  it('holds at most forkBound + 1 blocks however long it runs', () => {
    const committed = createCommitted(50);
    for (let height = 1; height <= 10_000; height++) committed.record(height, `h${height}`);
    expect(committed.newestFirst()).toHaveLength(51);
  });

  it('replaces the block at a height recorded again and refuses a lower one', () => {
    const committed = createCommitted(10);
    committed.record(5, 'a');
    committed.record(5, 'b');
    expect(committed.newestFirst()).toEqual([{ height: 5, hash: 'b' }]);
    expect(() => committed.record(4, 'c')).toThrow(RangeError);
  });

  it('truncates to a rollback height', () => {
    const committed = createCommitted(10);
    for (const height of [3, 5, 8]) committed.record(height, `h${height}`);
    committed.truncate(5);
    expect(committed.newestFirst().map((block) => block.height)).toEqual([5, 3]);
    committed.truncate(0);
    expect(committed.newestFirst()).toEqual([]);
  });

  it('rejects a fork bound that is not a positive integer', () => {
    expect(() => createCommitted(0)).toThrow(RangeError);
  });
});
