import type { Member, MemberResult } from '@invictus/chains';
import type { PoolFeeTarget } from '@invictus/db';
import { aerodrome } from '@invictus/protocols';
import { decodeFunctionResult, encodeFunctionData, type Hex } from 'viem';

/** The widest fee the column holds, in basis points (the whole input). */
const MAX_BPS = 10_000n;

/** The call that asks an Aerodrome factory what fee a pool charges on its curve. */
export const feeMember = (target: PoolFeeTarget): Member => ({
  target: `0x${target.factory}`,
  callData: encodeFunctionData({
    abi: aerodrome.v2.abi.factory,
    functionName: 'getFee',
    args: [`0x${target.pool}`, target.stable],
  }),
});

/** The fee in basis points from the answer; a revert, a malformed word or a fee past the whole input is no answer. */
export function feeOf(result: MemberResult | undefined): bigint | undefined {
  if (result === undefined || !result.ok) return undefined;
  try {
    const bps = decodeFunctionResult({
      abi: aerodrome.v2.abi.factory,
      functionName: 'getFee',
      data: result.data as Hex,
    }) as bigint;
    return bps >= 0n && bps <= MAX_BPS ? bps : undefined;
  } catch {
    return undefined;
  }
}
