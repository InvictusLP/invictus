import { decodeFunctionData, encodeAbiParameters, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { v3ReadPlan } from './v3.ts';

const pool = `0x${'11'.repeat(20)}` as Hex;
const token0 = `0x${'22'.repeat(20)}` as Hex;
const token1 = `0x${'33'.repeat(20)}` as Hex;
const target = { pool, token0, token1 };
const word = (value: bigint) => encodeAbiParameters([{ type: 'uint256' }], [value]);

describe('v3ReadPlan', () => {
  it('reads price, tick and liquidity from the pool', () => {
    const plan = v3ReadPlan('active-liquidity', target);
    expect(plan?.calls.map((c) => c.target)).toEqual([pool, pool]);
    // slot0 is seven words; the first is the price, the second the (signed) tick.
    const slot0 = encodeAbiParameters(
      [
        { type: 'uint160' },
        { type: 'int24' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'uint8' },
        { type: 'bool' },
      ],
      [79228162514264337593543950336n, -887272, 1, 1, 1, 0, true],
    );
    expect(plan?.decode([slot0, word(123456789012345678901234567890n)])).toEqual({
      sqrt_price: '79228162514264337593543950336',
      tick: '-887272',
      liquidity: '123456789012345678901234567890',
    });
  });

  it('reads each token balance of the pool from the token', () => {
    const plan = v3ReadPlan('balances', target);
    expect(plan?.calls.map((c) => c.target)).toEqual([token0, token1]);
    // balanceOf(address) selector 0x70a08231 and the pool as the argument.
    for (const c of plan?.calls ?? []) {
      expect(c.callData.startsWith('0x70a08231')).toBe(true);
      expect(c.callData.endsWith('11'.repeat(20))).toBe(true);
    }
    expect(plan?.decode([word(5n), word(2n ** 255n)])).toEqual({ reserve0: '5', reserve1: (2n ** 255n).toString() });
  });

  it('reads the global fee growth', () => {
    const plan = v3ReadPlan('fee-growth', target);
    expect(plan?.calls).toHaveLength(2);
    expect(
      decodeFunctionData({
        abi: [
          {
            type: 'function',
            name: 'feeGrowthGlobal0X128',
            inputs: [],
            outputs: [{ type: 'uint256' }],
            stateMutability: 'view',
          },
        ],
        data: plan?.calls[0]?.callData as Hex,
      }).functionName,
    ).toBe('feeGrowthGlobal0X128');
    expect(plan?.decode([word(1n), word(2n)])).toEqual({ fee_growth_global0: '1', fee_growth_global1: '2' });
  });

  it('refuses an answer that is not the type, and has no plan for a group it cannot read', () => {
    expect(() => v3ReadPlan('balances', target)?.decode(['0x', word(1n)])).toThrow();
    expect(v3ReadPlan('depth', target)).toBeUndefined();
  });
});
