import { toFunctionSelector } from 'viem';
import type { Hex } from './call.ts';
import type { ContractEntry } from './registry.ts';

/** Wrapping the native coin sends its value to the token: the amount is the call's own `value`. */
export type WrapCall = Readonly<{ name: 'deposit' }>;
/** Unwrapping takes `amount` base units of the wrapped token and pays the same amount of native coin to the caller. */
export type UnwrapCall = Readonly<{ name: 'withdraw'; amount: bigint }>;

const DEPOSIT = toFunctionSelector('deposit()') as Hex;
const WITHDRAW = toFunctionSelector('withdraw(uint256)') as Hex;

/**
 * The entry of a chain's wrapped native token (WETH9 and its kin): `deposit()` and `withdraw(uint256)`, nothing else.
 * Calldata is read exactly, so a call that carries bytes past its arguments does not decode. The token is registered for
 * the chain by its caller, from a deployment it sourced; none is named here.
 */
export function wrappedNative(chain: string, address: Hex, name: string): ContractEntry {
  return {
    chain,
    address,
    name,
    selectors: {
      [DEPOSIT]: {
        kind: 'leaf',
        name: 'deposit',
        decode: (data): WrapCall => {
          if (data.length !== 10) throw new Error('deposit takes no arguments');
          return { name: 'deposit' };
        },
      },
      [WITHDRAW]: {
        kind: 'leaf',
        name: 'withdraw',
        decode: (data): UnwrapCall => {
          if (data.length !== 10 + 64) throw new Error('withdraw takes one word');
          return { name: 'withdraw', amount: BigInt(`0x${data.slice(10)}`) };
        },
      },
    },
  };
}
