import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addRange, covers, gapKind, type Range, subtractRanges } from './coverage.ts';

const range = fc
  .tuple(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 1, max: 15 }))
  .map(([from, n]) => ({ from, to: from + n }));
const ranges = fc.array(range, { maxLength: 12 });
// The oracle: one boolean per second.
const bits = (rs: readonly Range[]) => Array.from({ length: 80 }, (_, t) => rs.some((r) => r.from <= t && t < r.to));
const build = (rs: Range[]) => rs.reduce<Range[]>((acc, r) => addRange(acc, r), []);

describe('coverage', () => {
  it('merges overlapping and touching ranges, never overlaps, and matches the per-second oracle', () => {
    fc.assert(
      fc.property(ranges, (rs) => {
        const merged = build(rs);
        expect(bits(merged)).toEqual(bits(rs));
        for (let i = 1; i < merged.length; i++)
          expect((merged[i - 1] as Range).to).toBeLessThan((merged[i] as Range).from);
        for (const r of merged) expect(r.from).toBeLessThan(r.to);
        for (let t = 0; t < 80; t++) expect(covers(merged, t)).toBe(bits(rs)[t]);
      }),
      { numRuns: 300 },
    );
  });
  it('subtracts like a per-second difference', () => {
    fc.assert(
      fc.property(ranges, ranges, (a, b) => {
        const left = build(a);
        const cut = build(b);
        const bl = bits(left);
        const bc = bits(cut);
        expect(bits(subtractRanges(left, cut))).toEqual(bl.map((x, t) => x && !bc[t]));
      }),
      { numRuns: 300 },
    );
  });
  it('tells no_trades inside coverage from missing outside', () => {
    const cov = build([{ from: 10, to: 20 }]);
    expect(gapKind(cov, 10)).toBe('no_trades');
    expect(gapKind(cov, 19)).toBe('no_trades');
    expect(gapKind(cov, 20)).toBe('missing');
    expect(gapKind(cov, 9)).toBe('missing');
  });
  it('refuses an empty range', () => {
    expect(() => addRange([], { from: 5, to: 5 })).toThrow(RangeError);
  });
});
