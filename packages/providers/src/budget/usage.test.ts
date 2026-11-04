import { describe, expect, it } from 'vitest';
import { codexCost } from './usage.ts';

const body = (computeUnits: unknown) => ({ data: { usageData: { total: { computeUnits } } } });

describe('codexCost', () => {
  it('reads micro-units as compute units', () => {
    expect(codexCost(body(4_002_800))).toBe(4.0028);
    expect(codexCost(body('5028000'))).toBe(5.028);
  });

  it('is absent, not zero, when the answer reports no usage', () => {
    expect(codexCost({ data: {} })).toBeUndefined();
    expect(codexCost(body(null))).toBeUndefined();
    expect(codexCost(body(''))).toBeUndefined();
    expect(codexCost(body(1.5))).toBeUndefined();
    expect(codexCost(body(Number.POSITIVE_INFINITY))).toBeUndefined();
    expect(codexCost(body(2e12))).toBeUndefined();
    expect(codexCost(body('9999999999999999999'))).toBeUndefined();
    expect(codexCost({ data: { usageData: { total: { computeUnits: 1, extra: 1 } } } })).toBeUndefined();
    expect(codexCost(body(-1))).toBeUndefined();
    expect(codexCost('<html>')).toBeUndefined();
  });
});
