import { type Address, isAddress } from 'viem';

// The low 14 bits of a hook's address are the callbacks the pool manager will call on it.
const HOOK_FLAGS = {
  beforeInitialize: 13n,
  afterInitialize: 12n,
  beforeAddLiquidity: 11n,
  afterAddLiquidity: 10n,
  beforeRemoveLiquidity: 9n,
  afterRemoveLiquidity: 8n,
  beforeSwap: 7n,
  afterSwap: 6n,
  beforeDonate: 5n,
  afterDonate: 4n,
  beforeSwapReturnsDelta: 3n,
  afterSwapReturnsDelta: 2n,
  afterAddLiquidityReturnsDelta: 1n,
  afterRemoveLiquidityReturnsDelta: 0n,
} as const;

export type HookPermissions = Readonly<Record<keyof typeof HOOK_FLAGS, boolean>>;

export function hookPermissions(hook: Address): HookPermissions {
  if (!isAddress(hook, { strict: false })) throw new TypeError('Invalid hook address');
  const bits = BigInt(hook);
  return Object.fromEntries(
    Object.entries(HOOK_FLAGS).map(([name, bit]) => [name, ((bits >> bit) & 1n) === 1n]),
  ) as HookPermissions;
}
