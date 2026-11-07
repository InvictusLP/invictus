import { describe, expect, it } from 'vitest';
import { hasRegistration, poolKeyId, registeredCallbacks } from './pool-key.ts';

const parameters = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}` as const;

describe('registeredCallbacks', () => {
  it('reads each callback from its bit, beforeInitialize on bit 0', () => {
    expect(registeredCallbacks(parameters(0x1n))).toMatchObject({ beforeInitialize: true, afterInitialize: false });
    expect(registeredCallbacks(parameters(0x40n))).toMatchObject({ beforeSwap: true, afterSwap: false });
    expect(registeredCallbacks(parameters(0x80n))).toMatchObject({ beforeSwap: false, afterSwap: true });
    expect(registeredCallbacks(parameters(0x2000n))).toMatchObject({
      afterRemoveLiquidityReturnsDelta: true,
      beforeInitialize: false,
    });
  });

  it('names fourteen callbacks and ignores the tick spacing above the low sixteen bits', () => {
    const all = Object.values(registeredCallbacks(parameters(0x3fffn)));
    expect(all).toHaveLength(14);
    expect(all.every(Boolean)).toBe(true);
    expect(Object.values(registeredCallbacks(parameters(0xa0000n))).some(Boolean)).toBe(false);
  });
});

describe('hasRegistration', () => {
  it('is true for any of the sixteen low bits, named or not, and false for the tick spacing alone', () => {
    expect(hasRegistration(parameters(0x0n))).toBe(false);
    expect(hasRegistration(parameters(0xa0000n))).toBe(false);
    expect(hasRegistration(parameters(0x4000n))).toBe(true);
    expect(hasRegistration(parameters(0x8000n))).toBe(true);
    expect(hasRegistration(parameters(0xa0040n))).toBe(true);
  });
});

describe('poolKeyId', () => {
  const key = {
    currency0: '0x0000000000000000000000000000000000000000',
    currency1: '0x55d398326f99059fF775485246999027B3197955',
    hooks: '0x0000000000000000000000000000000000000000',
    poolManager: '0xa0FfB9c1CE1Fe56963B0321B32E7A0302114058b',
    fee: 500,
    parameters: parameters(0xa0000n),
  } as const;

  it('hashes six words, so every field changes the id', () => {
    const id = poolKeyId(key);
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
    for (const changed of [
      { ...key, fee: 501 },
      { ...key, parameters: parameters(0xa0001n) },
      { ...key, poolManager: '0xeE04c68742e6Bf434bE8039580D2e89BBE55bc6f' },
      { ...key, hooks: '0x0000000000000000000000000000000000000040' },
    ] as const)
      expect(poolKeyId(changed)).not.toBe(id);
  });

  it('refuses a malformed address', () => {
    expect(() => poolKeyId({ ...key, hooks: '0x40' })).toThrow(TypeError);
  });
});
