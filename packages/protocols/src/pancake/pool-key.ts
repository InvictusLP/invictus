import { type Address, encodeAbiParameters, type Hex, isAddress, keccak256 } from 'viem';
import { type HookPermissions, permissionsFromBits } from '../families/singleton/hook-flags.ts';

/**
 * The six fields that identify a pool inside a PancakeSwap Infinity pool manager. The zero address is the chain's
 * native currency; `parameters` holds the hook callbacks in its low 16 bits and the variant's own settings above them.
 */
export type PoolKey = Readonly<{
  currency0: Address;
  currency1: Address;
  hooks: Address;
  poolManager: Address;
  fee: number;
  parameters: Hex;
}>;

/** A pool whose `fee` is exactly this value takes its fee from its hook. */
export const DYNAMIC_FEE_FLAG = 0x800000;

const POOL_KEY_PARAMETERS = [
  { type: 'address' },
  { type: 'address' },
  { type: 'address' },
  { type: 'address' },
  { type: 'uint24' },
  { type: 'bytes32' },
] as const;

/** keccak256(abi.encode(currency0, currency1, hooks, poolManager, fee, parameters)). */
export function poolKeyId(key: PoolKey): Hex {
  for (const address of [key.currency0, key.currency1, key.hooks, key.poolManager])
    if (!isAddress(address, { strict: false })) throw new TypeError('Invalid pool key address');
  return keccak256(
    encodeAbiParameters(POOL_KEY_PARAMETERS, [
      key.currency0,
      key.currency1,
      key.hooks,
      key.poolManager,
      key.fee,
      key.parameters,
    ]),
  );
}

/** The callbacks a pool registered, from bits 0..13 of its `parameters`; bits 14 and 15 are unused by the manager. */
export function registeredCallbacks(parameters: Hex): HookPermissions {
  return permissionsFromBits(BigInt(parameters) & 0xffffn, (position) => BigInt(position));
}

/** Whether any callback is registered, over all 16 bits: a bit this package does not name still means a hook acts. */
export function hasRegistration(parameters: Hex): boolean {
  return (BigInt(parameters) & 0xffffn) !== 0n;
}
