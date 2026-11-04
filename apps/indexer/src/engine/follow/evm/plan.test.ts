import { describe, expect, it } from 'vitest';
import { growSpan, nextRange, shrinkSpan } from './plan.ts';

describe('nextRange', () => {
  it('is null when the head has not moved past the checkpoint plus the margin', () => {
    expect(nextRange({ checkpoint: 10, head: 10, margin: 0, span: 5 })).toBeNull();
    expect(nextRange({ checkpoint: 10, head: 12, margin: 2, span: 5 })).toBeNull();
  });

  it('reads at most span blocks and never past the safe head', () => {
    expect(nextRange({ checkpoint: 10, head: 100, margin: 0, span: 5 })).toEqual({ from: 11, to: 15 });
    expect(nextRange({ checkpoint: 10, head: 13, margin: 0, span: 5 })).toEqual({ from: 11, to: 13 });
    expect(nextRange({ checkpoint: 10, head: 13, margin: 1, span: 5 })).toEqual({ from: 11, to: 12 });
  });

  it('refuses a span below one', () => {
    expect(() => nextRange({ checkpoint: 0, head: 5, margin: 0, span: 0 })).toThrow(RangeError);
  });

  it('walks every block exactly once, whatever the head and spans', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1664525 + 1013904223) % 2 ** 32;
      return seed % n;
    };
    for (let run = 0; run < 200; run++) {
      const margin = random(4);
      let head = random(30);
      let checkpoint = -1;
      const seen: number[] = [];
      for (let step = 0; step < 60; step++) {
        head += random(8);
        const range = nextRange({ checkpoint, head, margin, span: 1 + random(9) });
        if (range === null) continue;
        expect(range.from).toBe(checkpoint + 1);
        expect(range.to).toBeLessThanOrEqual(head - margin);
        for (let n = range.from; n <= range.to; n++) seen.push(n);
        checkpoint = range.to;
      }
      expect(seen).toEqual(Array.from({ length: seen.length }, (_, i) => i));
    }
  });
});

describe('span', () => {
  it('halves down to one and grows by the step up to the maximum', () => {
    expect(shrinkSpan(200)).toBe(100);
    expect(shrinkSpan(1)).toBe(1);
    expect(growSpan(95, 10, 100)).toBe(100);
    expect(growSpan(10, 10, 100)).toBe(20);
  });
});
