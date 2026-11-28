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
  unwrap: (data, call, budget) => {
    // Read only fixed-size words until both budgets pass. Offsets are relative to the ABI arguments,
    // and element offsets to the first array slot. Never copy a body during this preflight.
    const size = (data.length - 10) / 2;
    const word = (offset: number): number => {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > size - 32) throw new Error('invalid ABI offset');
      const value = BigInt(`0x${data.slice(10 + offset * 2, 10 + (offset + 32) * 2)}`);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid ABI word');
      return Number(value);
    };
    const start = word(0);
    const count = word(start);
    budget.checkCalls(count);
    const slots = start + 32;
    if (count > Math.floor((size - slots) / 32)) throw new Error('invalid ABI array');
    for (let index = 0; index < count; index++) {
      const body = slots + word(slots + index * 32);
      const length = word(body);
      if (length > size - body - 32) throw new Error('invalid ABI bytes');
      // Charge each reference, even if many slots point to the very same body.
      budget.chargeBytes(length);
    }
    const [items] = decodeAbiParameters([{ type: 'bytes[]' }], `0x${data.slice(10)}` as ViemHex);
    return items.map((item): Call => ({ to: call.to, data: item, value: 0n }));
  },
};
