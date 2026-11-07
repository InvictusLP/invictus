import { describe, expect, it } from 'vitest';
import { reviewHook } from './hooks.ts';
import { DYNAMIC_FEE_FLAG, type PoolKey } from './pool-key.ts';

const NONE = '0x0000000000000000000000000000000000000000';
const HOOK = '0x00000000000000000000000000000000000000Ab';
const parameters = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}` as const;
const key = (overrides: Partial<PoolKey>): PoolKey => ({
  currency0: NONE,
  currency1: '0x55d398326f99059fF775485246999027B3197955',
  hooks: NONE,
  poolManager: '0xa0FfB9c1CE1Fe56963B0321B32E7A0302114058b',
  fee: 500,
  parameters: parameters(0xa0000n),
  ...overrides,
});

describe('reviewHook', () => {
  it('lets a pool without a hook through', () => {
    expect(reviewHook(key({}), new Set())).toEqual({ ok: true, hook: null });
  });

  it('stops a pool with a hook nobody reviewed, whatever its callbacks', () => {
    expect(reviewHook(key({ hooks: HOOK, parameters: parameters(0xa0040n) }), new Set())).toEqual({
      ok: false,
      reason: 'hook not reviewed',
    });
    expect(reviewHook(key({ hooks: HOOK }), new Set([NONE]))).toMatchObject({ ok: false });
  });

  it('lets a reviewed hook through with the callbacks it registered, its address matched in any case', () => {
    const verdict = reviewHook(key({ hooks: HOOK, parameters: parameters(0xa00c0n) }), new Set([HOOK.toLowerCase()]));
    expect(verdict).toMatchObject({ ok: true, hook: HOOK });
    if (verdict.ok && verdict.hook)
      expect(
        Object.entries(verdict.callbacks)
          .filter(([, on]) => on)
          .map(([name]) => name),
      ).toEqual(['beforeSwap', 'afterSwap']);
  });

  it('stops callbacks or a dynamic fee with no hook, which the manager never creates', () => {
    for (const odd of [
      key({ parameters: parameters(0xa0040n) }),
      key({ parameters: parameters(0xa4000n) }),
      key({ fee: DYNAMIC_FEE_FLAG }),
    ])
      expect(reviewHook(odd, new Set([NONE]))).toEqual({ ok: false, reason: 'registration does not match the hook' });
  });
});
