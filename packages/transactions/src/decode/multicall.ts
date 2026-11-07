import { decodeAbiParameters, type Hex as ViemHex } from 'viem';
import type { Call, Hex } from './call.ts';
import type { WrapperEntry } from './registry.ts';

/** The selector of `multicall(bytes[])`, which Uniswap's periphery contracts expose. */
export const MULTICALL_SELECTOR: Hex = '0xac9650d8';

/**
 * The wrapper entry of `multicall(bytes[])`: each element is calldata for the same contract, sent with no value of its
 * own (the periphery runs them by delegatecall, so the outer value stays with the wrapper).
 */
export const selfMulticall: WrapperEntry = {
  kind: 'wrapper',
  name: 'multicall',
  unwrap: (data, call) => {
    const [items] = decodeAbiParameters([{ type: 'bytes[]' }], `0x${data.slice(10)}` as ViemHex);
    return items.map((item): Call => ({ to: call.to, data: item, value: 0n }));
  },
};
