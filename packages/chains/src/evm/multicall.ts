import { decodeFunctionResult, encodeFunctionData, type Hex, parseAbi } from 'viem';
import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';

/** Multicall3 is deployed at this address on every chain INVICTUS reads. */
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const abi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
]);

export type Member = { readonly target: Hex; readonly callData: Hex };
/** A member that failed is `{ ok: false }`; it never fails its neighbours. */
export type MemberResult = { readonly ok: true; readonly data: Hex } | { readonly ok: false };

export type MulticallLimits = {
  /** Gas offered per member; the call carries `members × gasPerMember`. */
  readonly gasPerMember: number;
  /** Largest return data of one member, in bytes. */
  readonly maxReturnBytes: number;
  readonly maxMembers: number;
};

const failed: MemberResult = { ok: false };

async function aggregate(
  transport: Transport,
  channel: CallRequest['channel'],
  members: readonly Member[],
  limits: MulticallLimits,
  block: number | undefined,
): Promise<MemberResult[]> {
  const callData = encodeFunctionData({
    abi,
    functionName: 'aggregate3',
    args: [members.map((m) => ({ target: m.target, allowFailure: true, callData: m.callData }))],
  });
  // Decoded once, inside the validation, so a malformed answer fails over to the next endpoint and is counted.
  let results: ReadonlyArray<{ success: boolean; returnData: Hex }> = [];
  await transport.call({
    channel,
    methodClass: 'state',
    method: 'eth_call',
    params: [
      { to: MULTICALL3, data: callData, gas: `0x${(members.length * limits.gasPerMember).toString(16)}` },
      block === undefined ? 'latest' : `0x${block.toString(16)}`,
    ],
    validate: (answer) => {
      if (typeof answer !== 'string') throw new ChainError('invalid', 'multicall: answer is not hex');
      try {
        results = decodeFunctionResult({ abi, functionName: 'aggregate3', data: answer as Hex });
      } catch {
        throw new ChainError('invalid', 'multicall: answer does not decode');
      }
      if (results.length !== members.length) throw new ChainError('invalid', 'multicall: wrong number of results');
    },
  });
  return results.map((r) =>
    r.success && (r.returnData.length - 2) / 2 <= limits.maxReturnBytes ? { ok: true, data: r.returnData } : failed,
  );
}

/**
 * One `eth_call` per group of members. A group whose call fails as a whole (a member burned the gas, the answer was
 * too big) is halved until the culprit stands alone, and a member alone that fails is a failed member.
 */
export async function multicall(
  transport: Transport,
  channel: CallRequest['channel'],
  members: readonly Member[],
  limits: MulticallLimits,
  /** Reads the state after this block instead of the latest, so every member answers for the same block. */
  block?: number,
): Promise<MemberResult[]> {
  if (members.length === 0) return [];
  if (limits.maxMembers < 1) throw new RangeError('maxMembers must be positive');
  if (members.length > limits.maxMembers) {
    const half = Math.ceil(members.length / 2);
    return [
      ...(await multicall(transport, channel, members.slice(0, half), limits, block)),
      ...(await multicall(transport, channel, members.slice(half), limits, block)),
    ];
  }
  try {
    return await aggregate(transport, channel, members, limits, block);
  } catch (error) {
    // Only a fault of the request itself is the members' doing; an outage or a refusal is not.
    if (!(error instanceof ChainError) || error.kind !== 'request') throw error;
    if (members.length === 1) return [failed];
    const half = Math.ceil(members.length / 2);
    return [
      ...(await multicall(transport, channel, members.slice(0, half), limits, block)),
      ...(await multicall(transport, channel, members.slice(half), limits, block)),
    ];
  }
}
