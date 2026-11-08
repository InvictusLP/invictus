import { describe, expect, it } from 'vitest';
import { checkBinRange, dlmmCapabilities } from './capabilities.ts';

describe('checkBinRange', () => {
  it('allows up to 1,400 bins, both ends included, and no more', () => {
    expect(dlmmCapabilities.hardMaxBins).toBe(1400);
    expect(checkBinRange(-700, 699)).toEqual({ ok: true, bins: 1400 });
    expect(checkBinRange(-700, 700)).toEqual({ ok: false, reason: 'too-many-bins' });
    expect(checkBinRange(5, 5)).toEqual({ ok: true, bins: 1 });
  });

  it('refuses an inverted or fractional range', () => {
    expect(checkBinRange(6, 5)).toEqual({ ok: false, reason: 'not-a-range' });
    expect(checkBinRange(0.5, 3)).toEqual({ ok: false, reason: 'not-a-range' });
    expect(checkBinRange(0, Number.NaN)).toEqual({ ok: false, reason: 'not-a-range' });
  });
});
