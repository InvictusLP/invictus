import { describe, expect, it } from 'vitest';
import { diff } from './diff.ts';

describe('diff', () => {
  it('lists only the leaves that differ, by path', () => {
    expect(diff({ a: 1, b: { c: 2, d: 3 } }, { a: 1, b: { c: 2, d: 4 } })).toEqual([
      { path: 'b.d', before: 3, after: 4 },
    ]);
  });

  it('shows an added and a removed field, and an array as one leaf', () => {
    expect(diff({ list: [1, 2], gone: true }, { list: [1, 3], added: 'x' })).toEqual([
      { path: 'added', before: undefined, after: 'x' },
      { path: 'gone', before: true, after: undefined },
      { path: 'list', before: [1, 2], after: [1, 3] },
    ]);
  });

  it('is empty for equal values', () => {
    expect(diff({ a: [1] }, { a: [1] })).toEqual([]);
    expect(diff(5, 5)).toEqual([]);
  });
});
