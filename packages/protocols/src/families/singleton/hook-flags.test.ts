import { describe, expect, it } from 'vitest';
import { hookPermissions } from './hook-flags.ts';

describe('hookPermissions', () => {
  it('reads each flag from its bit of the address', () => {
    expect(hookPermissions('0x0000000000000000000000000000000000000080')).toMatchObject({
      beforeSwap: true,
      afterSwap: false,
    });
    expect(hookPermissions('0x0000000000000000000000000000000000002000')).toMatchObject({
      beforeInitialize: true,
      beforeSwap: false,
    });
    expect(hookPermissions('0x0000000000000000000000000000000000000001')).toMatchObject({
      afterRemoveLiquidityReturnsDelta: true,
    });
  });

  it('ignores every bit above the low fourteen', () => {
    const none = Object.values(hookPermissions('0xffffffffffffffffffffffffffffffffffffc000'));
    expect(none.every((flag) => !flag)).toBe(true);
    const all = Object.values(hookPermissions('0x0000000000000000000000000000000000003fff'));
    expect(all).toHaveLength(14);
    expect(all.every(Boolean)).toBe(true);
  });

  it('refuses a malformed address', () => {
    expect(() => hookPermissions('0x80' as `0x${string}`)).toThrow(TypeError);
  });
});
