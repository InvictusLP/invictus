import { aerodrome } from '@invictus/protocols';
import { decodeFunctionData, encodeFunctionResult, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { feeMember, feeOf } from './solidly.ts';

const target = { pool_id: '1', factory: 'aa'.repeat(20), pool: 'bb'.repeat(20), stable: true };
const answer = (bps: bigint) => ({
  ok: true as const,
  data: encodeFunctionResult({ abi: aerodrome.v2.abi.factory, functionName: 'getFee', result: bps }) as Hex,
});

describe('Aerodrome pool fee', () => {
  it("asks the pool's factory for the fee of the pool on its curve", () => {
    const member = feeMember(target);
    expect(member.target).toBe(`0x${'aa'.repeat(20)}`);
    const call = decodeFunctionData({ abi: aerodrome.v2.abi.factory, data: member.callData });
    expect(call.functionName).toBe('getFee');
    const [pool, stable] = call.args as [string, boolean];
    expect([pool.toLowerCase(), stable]).toEqual([`0x${'bb'.repeat(20)}`, true]);
    expect(
      decodeFunctionData({ abi: aerodrome.v2.abi.factory, data: feeMember({ ...target, stable: false }).callData })
        .args?.[1],
    ).toBe(false);
  });

  it('reads the fee in basis points, and gives none for a revert, a malformed word or a fee past the whole input', () => {
    expect(feeOf(answer(30n))).toBe(30n);
    expect(feeOf(answer(0n))).toBe(0n);
    expect(feeOf(answer(10_000n))).toBe(10_000n);
    expect(feeOf(answer(10_001n))).toBeUndefined();
    expect(feeOf({ ok: false })).toBeUndefined();
    expect(feeOf({ ok: true, data: '0x12' })).toBeUndefined();
    expect(feeOf(undefined)).toBeUndefined();
  });
});
