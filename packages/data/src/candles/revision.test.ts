import { describe, expect, it } from 'vitest';
import { RevisionOverflow, revisionOf } from './revision.ts';

describe('revisionOf', () => {
  it('orders by block, then position, and refuses a position that does not fit', () => {
    expect(revisionOf(1, 0)).toBe(2n ** 32n);
    expect(revisionOf(1, 5) < revisionOf(2, 0)).toBe(true);
    expect(() => revisionOf(1, 2 ** 32)).toThrow(RevisionOverflow);
  });
});
