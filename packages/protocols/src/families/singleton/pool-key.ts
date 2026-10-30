import { type Address, encodeAbiParameters, type Hex, isAddress, keccak256 } from 'viem';

/** The five fields that identify a pool inside a singleton pool manager. The zero address is the chain's native currency. */
export type PoolKey = Readonly<{
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}>;

const POOL_KEY_PARAMETERS = [
  { type: 'address' },
  { type: 'address' },
  { type: 'uint24' },
  { type: 'int24' },
  { type: 'address' },
] as const;

/** keccak256(abi.encode(currency0, currency1, fee, tickSpacing, hooks)). */
export function poolKeyToId(key: PoolKey): Hex {
  for (const address of [key.currency0, key.currency1, key.hooks])
    if (!isAddress(address, { strict: false })) throw new TypeError('Invalid pool key address');
  if (BigInt(key.currency0) >= BigInt(key.currency1))
    throw new RangeError('Pool key currencies must be strictly ascending');
  return keccak256(
    encodeAbiParameters(POOL_KEY_PARAMETERS, [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]),
  );
}
