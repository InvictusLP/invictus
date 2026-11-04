import { describe, expect, it } from 'vitest';
import { shapesSwaps } from './hooks.ts';

describe('shapesSwaps', () => {
  it('is false without a hook and for a hook that only observes', () => {
    expect(shapesSwaps('0x0000000000000000000000000000000000000000')).toBe(false);
    expect(shapesSwaps('0x0000000000000000000000000000000000000080')).toBe(false);
  });
  it('is true for a hook that returns a delta before or after the swap', () => {
    expect(shapesSwaps('0x0000000000000000000000000000000000000008')).toBe(true);
    expect(shapesSwaps('0x0000000000000000000000000000000000000004')).toBe(true);
  });
});
