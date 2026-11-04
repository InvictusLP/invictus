import { describe, expect, it } from 'vitest';
import {
  applyTwiceChangesNothing,
  checkpointNeverMovesBack,
  nothingFromInvalidAnswers,
  oneWriterAtATime,
  provisionalNeverStored,
  redisNotAhead,
  rowsEqualCanonical,
  stateEqualsReplay,
  withinCapacity,
} from './invariants.ts';
import type { Block } from './sim/chain.ts';
import type { Row } from './sim/storage.ts';

const block: Block = { height: 1, hash: 'h1', parent: 'h0', logs: [{ pool: 'a', amount: 5n, index: 0, tx: 'h1/0' }] };
const row = (key: string, amount: bigint): Row => ({ key, height: 1, pool: 'a', amount, answer: 1, tx: key });

describe('the invariants flag a violation and accept a valid case', () => {
  it('I1 checkpoint never moves back', () => {
    expect(
      checkpointNeverMovesBack(
        [
          { from: 5, to: 6, cause: 'advance' },
          { from: 6, to: 3, cause: 'rollback' },
        ],
        4,
      ),
    ).toEqual([]);
    expect(checkpointNeverMovesBack([{ from: 6, to: 5, cause: 'advance' }], 4)).toHaveLength(1);
    expect(checkpointNeverMovesBack([{ from: 9, to: 4, cause: 'rollback' }], 4)).toHaveLength(1);
  });

  it('I2 rows equal the canonical logs', () => {
    expect(rowsEqualCanonical(new Map([['1:0', row('1:0', 5n)]]), [block], 1)).toEqual([]);
    expect(rowsEqualCanonical(new Map([['1:0', row('1:0', 6n)]]), [block], 1)).toHaveLength(1);
    expect(rowsEqualCanonical(new Map(), [block], 1)).toHaveLength(1);
    expect(rowsEqualCanonical(new Map(), [block], 0)).toEqual([]);
  });

  it('I3 applying twice changes nothing', () => {
    const rows = new Set<string>();
    expect(
      applyTwiceChangesNothing(
        () => rows.add('x'),
        () => [...rows].join(),
      ),
    ).toEqual([]);
    let n = 0;
    expect(
      applyTwiceChangesNothing(
        () => n++,
        () => String(n),
      ),
    ).toHaveLength(1);
  });

  it('I4 state equals a replay of the rows', () => {
    const replay = (rows: readonly Row[]) => rows.reduce((sum, r) => sum + r.amount, 0n);
    expect(stateEqualsReplay(5n, [row('1:0', 5n)], replay)).toEqual([]);
    expect(stateEqualsReplay(4n, [row('1:0', 5n)], replay)).toHaveLength(1);
  });

  it('I5 redis is never ahead of postgres, and equal after publish', () => {
    expect(redisNotAhead(new Map([['a', 2]]), new Map([['a', 3]]), false)).toEqual([]);
    expect(redisNotAhead(new Map([['a', 3]]), new Map([['a', 3]]), true)).toEqual([]);
    expect(redisNotAhead(new Map([['a', 4]]), new Map([['a', 3]]), false)).toHaveLength(1);
    expect(redisNotAhead(new Map([['a', 2]]), new Map([['a', 3]]), true)).toHaveLength(1);
    expect(redisNotAhead(new Map([['a', 1]]), new Map(), false)).toHaveLength(1);
  });

  it('I6 no provisional value in postgres, each resolved by its block + 2', () => {
    expect(provisionalNeverStored([], [{ id: 'p', block: 5, resolved: false }], 6)).toEqual([]);
    expect(provisionalNeverStored([], [{ id: 'p', block: 5, resolved: true }], 9)).toEqual([]);
    expect(provisionalNeverStored(['p'], [], 0)).toHaveLength(1);
    expect(provisionalNeverStored([], [{ id: 'p', block: 5, resolved: false }], 7)).toHaveLength(1);
  });

  it('I7 nothing from an invalid answer', () => {
    expect(nothingFromInvalidAnswers([1, 2], new Set([3]))).toEqual([]);
    expect(nothingFromInvalidAnswers([1, 3], new Set([3]))).toHaveLength(1);
  });

  it('I8 one writer at a time', () => {
    const grants = [
      { holder: 'a', from: 0, to: 10 },
      { holder: 'b', from: 10, to: 20 },
    ];
    expect(
      oneWriterAtATime(grants, [
        { holder: 'a', at: 5 },
        { holder: 'b', at: 15 },
      ]),
    ).toEqual([]);
    expect(oneWriterAtATime([...grants, { holder: 'b', from: 5, to: 8 }], [])).toHaveLength(1);
    expect(oneWriterAtATime(grants, [{ holder: 'a', at: 15 }])).toHaveLength(1);
  });

  it('I9 bounded structures stay within capacity', () => {
    expect(withinCapacity([{ name: 'ring', size: 256, capacity: 256 }])).toEqual([]);
    expect(withinCapacity([{ name: 'ring', size: 257, capacity: 256 }])).toHaveLength(1);
  });
});
