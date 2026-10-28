// The live state of one pool as the workstation holds it in the query cache: the snapshot, then every delta folded in
// order. Folding the deltas from revision N to M over the snapshot at N gives the snapshot at M; the test of the mock
// stream holds the two side by side.
import { type LiveDelta, type LiveSnapshot, type PoolLiveState, SWAP_LIMIT } from '@/internal/schemas/public';

export type PoolLive = PoolLiveState & { revision: number; asOf: number };

export const fromSnapshot = (message: LiveSnapshot): PoolLive => ({
  ...message.state,
  revision: message.revision,
  asOf: message.asOf,
});

/** The state after a batch of consecutive deltas. The deltas of one animation frame arrive here together. */
export const foldDeltas = (state: PoolLive, deltas: readonly LiveDelta[]): PoolLive => {
  let next = state;
  for (const delta of deltas) {
    if (delta.revision !== next.revision + 1) continue;
    next = {
      ...next,
      revision: delta.revision,
      asOf: delta.asOf,
      ...(delta.price !== undefined ? { price: { status: 'exact', value: delta.price, observedAt: delta.asOf } } : {}),
      ...(delta.priceUsd !== undefined
        ? { priceUsd: { status: 'exact', value: delta.priceUsd, observedAt: delta.asOf } }
        : {}),
      ...(delta.candle ? { candle: delta.candle } : {}),
      ...(delta.swaps?.length ? { swaps: [...delta.swaps, ...next.swaps].slice(0, SWAP_LIMIT) } : {}),
      ...(delta.liquidityRevision !== undefined ? { liquidityRevision: delta.liquidityRevision } : {}),
    };
  }
  return next;
};

/** A live value is shown as `stale`, with its age, once it is older than twice the interval it should arrive in. */
export const isStale = (asOf: number, now: number, intervalSeconds: number) => now - asOf > 2 * intervalSeconds;
