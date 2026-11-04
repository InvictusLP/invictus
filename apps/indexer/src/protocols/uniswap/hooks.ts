import { hookPermissions } from '@invictus/protocols';
import type { Address } from 'viem';

/** Whether the hook can change the amounts a swap moves (it returns a delta), so its swaps are marked on the pool. */
export function shapesSwaps(hooks: Address): boolean {
  const permissions = hookPermissions(hooks);
  return permissions.beforeSwapReturnsDelta || permissions.afterSwapReturnsDelta;
}
