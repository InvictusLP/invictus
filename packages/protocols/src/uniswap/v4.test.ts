import { describe, expect, it } from 'vitest';
import { v4 } from './v4.ts';

const initialize = {
  id: `0x${'ab'.repeat(32)}`,
  currency0: `0x${'00'.repeat(20)}`,
  currency1: `0x${'22'.repeat(20)}`,
  fee: 0x800000,
  tickSpacing: 60,
  hooks: `0x${'00'.repeat(20)}`,
  sqrtPriceX96: 1n << 96n,
  tick: 0,
};

describe('v4 creation event', () => {
  it('accepts the decoded arguments of Initialize, a native currency and a dynamic fee included', () => {
    expect(v4.parse.initialize(initialize)).toEqual({
      ...initialize,
      currency0: { kind: 'native' },
      currency1: { kind: 'address', value: initialize.currency1 },
    });
  });

  it.each([
    { ...initialize, id: '0x12' },
    { ...initialize, fee: 0x1000000 },
    { ...initialize, sqrtPriceX96: 0n },
    { ...initialize, extra: 1 },
  ])('refuses case %#', (args) => {
    expect(() => v4.parse.initialize(args)).toThrow();
  });
});
