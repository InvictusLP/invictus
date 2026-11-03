import type { FieldGroup, GroupMode } from '@invictus/contracts/internal';

/** How a pool's state is read: reserve pairs, ticks, a singleton, bins, or the vault-backed constant product. */
export const POOL_FAMILIES = ['product', 'tick', 'singleton', 'bin', 'vault-product'] as const;
export type PoolFamily = (typeof POOL_FAMILIES)[number];

/**
 * What a family's events give per field group; a group a family does not have is absent. A price is always `exact`
 * from the events and is not a group. Fee growth is given by no event.
 */
export const GROUP_MODES: Readonly<Record<PoolFamily, Readonly<Partial<Record<FieldGroup, GroupMode>>>>> = {
  product: { balances: 'delta', 'fee-growth': 'none' },
  tick: { 'active-liquidity': 'delta', balances: 'delta', depth: 'delta', 'fee-growth': 'none' },
  singleton: { 'active-liquidity': 'delta', balances: 'delta', depth: 'delta', 'fee-growth': 'none' },
  bin: { 'active-liquidity': 'delta', balances: 'delta', depth: 'delta', 'fee-growth': 'none' },
  'vault-product': { balances: 'exact', 'fee-growth': 'none' },
};
