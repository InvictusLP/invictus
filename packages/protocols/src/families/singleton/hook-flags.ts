import { type Address, isAddress } from 'viem';

/** The fourteen callbacks a hook can ask for, in the order of their bit in a Pancake bitmap (bit 0 first). */
const HOOK_CALLBACKS = [
  'beforeInitialize',
  'afterInitialize',
  'beforeAddLiquidity',
  'afterAddLiquidity',
  'beforeRemoveLiquidity',
  'afterRemoveLiquidity',
  'beforeSwap',
  'afterSwap',
  'beforeDonate',
  'afterDonate',
  'beforeSwapReturnsDelta',
  'afterSwapReturnsDelta',
  'afterAddLiquidityReturnsDelta',
  'afterRemoveLiquidityReturnsDelta',
] as const;

export type HookPermissions = Readonly<Record<(typeof HOOK_CALLBACKS)[number], boolean>>;

/** The flags of a bit field, where `bitOf` gives the bit of the callback at each position of `HOOK_CALLBACKS`. */
export function permissionsFromBits(bits: bigint, bitOf: (position: number) => bigint): HookPermissions {
  return Object.fromEntries(
    HOOK_CALLBACKS.map((name, position) => [name, ((bits >> bitOf(position)) & 1n) === 1n]),
  ) as HookPermissions;
}

/** Uniswap v4: the low 14 bits of a hook's address are the callbacks the pool manager will call, `beforeInitialize` on bit 13. */
export function hookPermissions(hook: Address): HookPermissions {
  if (!isAddress(hook, { strict: false })) throw new TypeError('Invalid hook address');
  return permissionsFromBits(BigInt(hook), (position) => BigInt(HOOK_CALLBACKS.length - 1 - position));
}
