import { type Address, decodeAbiParameters, parseAbiParameters, toFunctionSelector, type Hex as ViemHex } from 'viem';
import type { Hex } from './call.ts';
import type { ContractEntry } from './registry.ts';

/** An allowance a token is asked to grant: `spender` may move up to `amount` base units of the caller's balance. */
export type ApproveCall = Readonly<{ name: 'approve'; spender: Address; amount: bigint }>;

const APPROVE = parseAbiParameters('address spender, uint256 amount');
const APPROVE_SELECTOR = toFunctionSelector('approve(address,uint256)') as Hex;

/** The entry of a token: `approve`, nothing else. A token is registered for the chain and pool that use it. */
export function erc20(chain: string, address: Hex, name: string): ContractEntry {
  return {
    chain,
    address,
    name,
    selectors: {
      [APPROVE_SELECTOR]: {
        kind: 'leaf',
        name: 'approve',
        decode: (data): ApproveCall => {
          const [spender, amount] = decodeAbiParameters(APPROVE, `0x${data.slice(10)}` as ViemHex);
          return { name: 'approve', spender, amount };
        },
      },
    },
  };
}
