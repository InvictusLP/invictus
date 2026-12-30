// The live state of one pool as the workstation holds it in the query cache: the snapshot, then every delta folded in
// order. Folding the deltas from revision N to M over the snapshot at N gives the snapshot at M; the test of the mock
// stream holds the two side by side.
import { type LiveDelta, type LiveSnapshot, type PoolLiveState, SWAP_LIMIT } from '@invictus/schemas';

export type PoolLive = PoolLiveState & { revision: number; asOf: number };

export const fromSnapshot = (message: LiveSnapshot): PoolLive => ({
  ...message.state,
  revision: message.revision,
  asOf: message.asOf,
});

type Swap = PoolLive['swaps'][number];

/**
 * The swaps with those of a delta added, newest first. One that arrives late takes its place by its own time and never
 * passes for the latest; one already held is not added again.
 */
const withSwaps = (held: Swap[], added: readonly Swap[]) => {
  const ids = new Set(held.map(({ id }) => id));
  const fresh = added.filter(({ id }) => !ids.has(id) && ids.add(id));
  return [...fresh, ...held].sort((a, b) => b.time - a.time).slice(0, SWAP_LIMIT);
};

export const isTrade = ({ side }: Swap) => side === 'buy' || side === 'sell';

/** The pool's latest swap, or null when the state holds none. A deposit or a withdrawal is not a trade. */
export const lastTradeOf = (state: PoolLive | null): Swap | null => state?.swaps.find(isTrade) ?? null;

/** The state after a batch of consecutive deltas. The deltas of one animation frame arrive here together. */
export const foldDeltas = (state: PoolLive, deltas: readonly LiveDelta[]): PoolLive => {
  let next = state;
  for (const delta of deltas) {
    if (delta.revision !== next.revision + 1) continue;
    next = {
      ...next,
      revision: delta.revision,
      asOf: delta.asOf,
      ...(delta.price !== undefined ? { price: delta.price } : {}),
      ...(delta.priceUsd !== undefined ? { priceUsd: delta.priceUsd } : {}),
      ...(delta.candle ? { candle: delta.candle } : {}),
      ...(delta.swaps?.length ? { swaps: withSwaps(next.swaps, delta.swaps) } : {}),
      ...(delta.liquidityRevision !== undefined ? { liquidityRevision: delta.liquidityRevision } : {}),
    };
  }
  return next;
};

/** A live value is shown as `stale`, with its age, once it is older than twice the interval it should arrive in. */
export const isStale = (asOf: number, now: number, intervalSeconds: number) => now - asOf > 2 * intervalSeconds;
