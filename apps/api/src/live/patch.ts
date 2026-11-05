import { type LiveDelta, type PoolLiveState, SWAP_LIMIT } from '@invictus/contracts';

/** What a delta changes: the fields it carries, and when it was true. */
export type Patch = Omit<LiveDelta, 'type' | 'topic' | 'revision'>;

/**
 * The patch that equals `left` then `right`. Scalars and the candle of one bucket: the right one wins. Swaps are newest
 * first, so the right ones go in front, cut to the limit. The liquidity revision only grows. Associative, so a run of
 * patches merges in any grouping into the same patch.
 */
export function mergePatch(left: Patch, right: Patch): Patch {
  const merged = { ...left, ...right };
  if (left.swaps && right.swaps) merged.swaps = [...right.swaps, ...left.swaps].slice(0, SWAP_LIMIT);
  if (left.liquidityRevision !== undefined && right.liquidityRevision !== undefined)
    merged.liquidityRevision = Math.max(left.liquidityRevision, right.liquidityRevision);
  return merged;
}

/** The state after a patch, by the same rules as `mergePatch` and as the web folds a delta. */
export function applyPatch(state: PoolLiveState, patch: Patch): PoolLiveState {
  return {
    ...state,
    price: patch.price ?? state.price,
    priceUsd: patch.priceUsd ?? state.priceUsd,
    candle: patch.candle ?? state.candle,
    swaps: patch.swaps ? [...patch.swaps, ...state.swaps].slice(0, SWAP_LIMIT) : state.swaps,
    liquidityRevision: Math.max(state.liquidityRevision, patch.liquidityRevision ?? 0),
  };
}

/** Whether `patch` carries the candle of a bucket other than the one `pending` holds, which closes that bucket. */
export const opensBucket = (pending: Patch | undefined, patch: Patch): boolean =>
  pending?.candle !== undefined && patch.candle !== undefined && patch.candle.time !== pending.candle.time;
