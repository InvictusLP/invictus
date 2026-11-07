import { type Address, encodeAbiParameters, getAddress, type Hex, isAddress, keccak256 } from 'viem';
import { z } from 'zod';
import type { Currency } from '../currency.ts';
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

/** The fields every Infinity `Initialize` event carries; the manager that emitted it is the log's address. */
type InitializedKey = Readonly<{
  id: string;
  currency0: string;
  currency1: string;
  hooks: string;
  fee: number;
  parameters: string;
}>;

/**
 * The key an `Initialize` event describes, as the manager emitting it would have hashed it. Throws when the currencies
 * are not ascending, the fee is above `maxFee` and not the dynamic flag, or the id is not the hash of the key: a pool read
 * from the wrong manager or with a forged key does not pass.
 */
export function keyOfInitialize(event: InitializedKey, manager: string, maxFee: number): PoolKey {
  const key: PoolKey = {
    currency0: getAddress(event.currency0),
    currency1: getAddress(event.currency1),
    hooks: getAddress(event.hooks),
    poolManager: getAddress(manager),
    fee: event.fee,
    parameters: event.parameters as Hex,
  };
  if (BigInt(key.currency0) >= BigInt(key.currency1)) throw new RangeError('Pool currencies are not ascending');
  if (key.fee !== DYNAMIC_FEE_FLAG && key.fee > maxFee) throw new RangeError('Fee above its maximum');
  if (poolKeyId(key) !== event.id.toLowerCase()) throw new RangeError('Pool id is not the hash of its key');
  return key;
}

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const word = z.string().regex(/^0x[0-9a-fA-F]{64}$/);

/** The arguments every Infinity `Initialize` event shares, for a variant's own schema to extend. */
export const initializeShape = {
  id: word,
  currency0: address,
  currency1: address,
  hooks: address,
  fee: z.int().min(0).max(0xffffff),
  parameters: word,
} as const;

/** Infinity writes the native asset as `address(0)`; this is the only place it is mapped. */
export const currencyOf = (value: string): Currency => {
  const lower = value.toLowerCase();
  return /^0x0{40}$/.test(lower) ? { kind: 'native' } : { kind: 'address', value: lower };
};
